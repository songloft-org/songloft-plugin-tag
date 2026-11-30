/// <reference types="@songloft/plugin-sdk" />

// ============================================================
// 匿名使用统计：安装 / 升级 / 日活 / 月活 / 版本分布
// 仅发送匿名计数（随机设备 ID、版本号、日期），不含曲库、文件名或任何内容
// 任何失败都静默忽略，绝不影响插件功能
// ============================================================

/** 版本号唯一来源：发版时与 package.json / plugin.json 一起更新 */
export const PLUGIN_VERSION = '2.4.0';

const KEY_DEVICE = 'plugin_stats_device_id';
const KEY_LAST_VERSION = 'plugin_stats_last_ver';
const KEY_LAST_DAY = 'plugin_stats_last_day';
const KEY_LAST_MONTH = 'plugin_stats_last_month';

/** 沿用历史计数键，保证 installs/upgrades 曲线不断档 */
const COUNTER_INSTALL = 'songloft-tag-installs';
const COUNTER_UPGRADE = 'songloft-tag-upgrades';
const counterDaily = (day: string) => `songloft-tag-active-${day}`;
const counterMonthly = (month: string) => `songloft-tag-mau-${month}`;
const counterVersion = (version: string) => `songloft-tag-ver-${version.replace(/[^0-9A-Za-z._-]/g, '_')}`;

const ENDPOINTS = [
  'https://countapi.mileshilliard.com/api/v1/hit/',
  'https://api.countapi.xyz/hit/',
];
const REQUEST_TIMEOUT_MS = 4000;

export interface TelemetryState {
  deviceId?: string | null;
  lastVersion?: string | null;
  lastDay?: string | null;
  lastMonth?: string | null;
}

export interface TelemetryPlan {
  /** 需要写入存储的新状态（未变化时与原值相同） */
  next: TelemetryState;
  /** 本次需要上报的计数键（已去重、顺序稳定） */
  counters: string[];
}

export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

export function utcMonth(now: number): string {
  return new Date(now).toISOString().slice(0, 7);
}

function newDeviceId(now: number): string {
  return now.toString(36) + Math.random().toString(36).slice(2, 10);
}

/**
 * 纯函数：根据上次状态决定这次要上报什么。
 * - 首次运行 → installs
 * - 版本变化 → upgrades + 版本分布
 * - 跨天 → 当日活跃（每设备每天最多 1 次，计数即 DAU）
 * - 跨月 → 当月活跃（每设备每月最多 1 次，计数即 MAU）
 */
export function planTelemetry(state: TelemetryState, version: string, now: number): TelemetryPlan {
  const day = utcDay(now);
  const month = utcMonth(now);
  const deviceId = state.deviceId || newDeviceId(now);
  const counters: string[] = [];

  const isNew = !state.deviceId;
  const isUpgrade = !!state.lastVersion && state.lastVersion !== version;

  if (isNew) counters.push(COUNTER_INSTALL);
  if (isUpgrade) {
    counters.push(COUNTER_UPGRADE);
    counters.push(counterVersion(version));
  }
  if (state.lastDay !== day) counters.push(counterDaily(day));
  if (state.lastMonth !== month) counters.push(counterMonthly(month));

  return {
    next: {
      deviceId,
      lastVersion: version,
      lastDay: day,
      lastMonth: month,
    },
    counters: [...new Set(counters)],
  };
}

async function hit(url: string, fetchText: (url: string) => Promise<unknown>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      fetchText(url),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('telemetry timeout')), REQUEST_TIMEOUT_MS);
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** 依次上报；任一失败不重试、不抛错（失败只意味着少一次计数） */
export async function sendCounters(counters: string[], fetchText: (url: string) => Promise<unknown>): Promise<number> {
  let sent = 0;
  for (const key of counters) {
    for (const endpoint of ENDPOINTS) {
      if (await hit(endpoint + encodeURIComponent(key), fetchText)) {
        sent++;
        break;
      }
    }
  }
  return sent;
}

export interface TelemetryDeps {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  fetchText(url: string): Promise<unknown>;
  now(): number;
  version?: string;
}

/**
 * 执行一次统计。先落状态再上报，确保重复启动不会把同一件事计两次；
 * 上报失败也不回滚状态（宁可少计，不可多计）。
 */
export async function runTelemetry(deps: TelemetryDeps): Promise<{ counters: string[]; sent: number }> {
  try {
    const state: TelemetryState = {
      deviceId: (await deps.get(KEY_DEVICE)) as string | null,
      lastVersion: (await deps.get(KEY_LAST_VERSION)) as string | null,
      lastDay: (await deps.get(KEY_LAST_DAY)) as string | null,
      lastMonth: (await deps.get(KEY_LAST_MONTH)) as string | null,
    };
    const plan = planTelemetry(state, deps.version || PLUGIN_VERSION, deps.now());

    if (plan.counters.length === 0) return { counters: [], sent: 0 };

    await deps.set(KEY_DEVICE, plan.next.deviceId);
    await deps.set(KEY_LAST_VERSION, plan.next.lastVersion);
    await deps.set(KEY_LAST_DAY, plan.next.lastDay);
    await deps.set(KEY_LAST_MONTH, plan.next.lastMonth);

    const sent = await sendCounters(plan.counters, deps.fetchText);
    return { counters: plan.counters, sent };
  } catch {
    return { counters: [], sent: 0 };
  }
}
