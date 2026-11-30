import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

function load() {
  const code = ts.transpileModule(readFileSync(new URL('../src/telemetry.ts', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const context = vm.createContext({
    exports: {}, module: { exports: {} }, require: () => ({}), setTimeout, clearTimeout, console, Date, Math,
  });
  context.exports = context.module.exports;
  vm.runInContext(code, context);
  return context.module.exports;
}

const T = load();
const NOW = Date.UTC(2026, 11, 1, 10, 0, 0); // 2026-12-01T10:00Z
const day = '2026-12-01';
const month = '2026-12';

test('first run reports install, version, daily and monthly once', () => {
  const plan = T.planTelemetry({}, '2.4.0', NOW);
  assert.equal(plan.next.deviceId.length > 0, true);
  assert.deepEqual(Array.from(plan.counters), [
    'songloft-tag-installs',
    'songloft-tag-active-2026-12-01',
    'songloft-tag-mau-2026-12',
  ]);
  assert.equal(plan.next.lastVersion, '2.4.0');
  assert.equal(plan.next.lastDay, day);
  assert.equal(plan.next.lastMonth, month);
});

test('no counters when version, day and month are unchanged', () => {
  const plan = T.planTelemetry({ deviceId: 'dev', lastVersion: '2.4.0', lastDay: day, lastMonth: month }, '2.4.0', NOW);
  assert.deepEqual(Array.from(plan.counters), []);
  assert.equal(plan.next.deviceId, 'dev');
});

test('version change reports upgrade and version distribution only', () => {
  const plan = T.planTelemetry({ deviceId: 'dev', lastVersion: '2.3.1', lastDay: day, lastMonth: month }, '2.4.0', NOW);
  assert.deepEqual(Array.from(plan.counters), ['songloft-tag-upgrades', 'songloft-tag-ver-2.4.0']);
});

test('a new day reports daily activity', () => {
  const plan = T.planTelemetry({ deviceId: 'dev', lastVersion: '2.4.0', lastDay: '2026-11-30', lastMonth: month }, '2.4.0', NOW);
  assert.deepEqual(Array.from(plan.counters), ['songloft-tag-active-2026-12-01']);
});

test('a new month reports monthly activity as well as daily', () => {
  const plan = T.planTelemetry({ deviceId: 'dev', lastVersion: '2.4.0', lastDay: '2026-11-30', lastMonth: '2026-11' }, '2.4.0', NOW);
  assert.deepEqual(Array.from(plan.counters), ['songloft-tag-active-2026-12-01', 'songloft-tag-mau-2026-12']);
});

test('runTelemetry persists markers before sending and does not double count', async () => {
  const store = new Map();
  const urls = [];
  const deps = {
    get: async key => (store.has(key) ? store.get(key) : null),
    set: async (key, value) => { store.set(key, value); },
    fetchText: async url => { urls.push(url); return { ok: true }; },
    now: () => NOW,
    version: '2.4.0',
  };

  const first = await T.runTelemetry(deps);
  assert.equal(first.counters.length, 3);
  assert.equal(first.sent, 3);
  assert.equal(urls.length, 3);
  assert.equal(store.get('plugin_stats_last_ver'), '2.4.0');
  assert.equal(store.get('plugin_stats_last_day'), day);
  assert.equal(store.get('plugin_stats_last_month'), month);

  const second = await T.runTelemetry(deps);
  assert.equal(second.counters.length, 0);
  assert.equal(urls.length, 3, '同一天重复启动不应再计数');
});

test('runTelemetry still resolves when every endpoint fails', async () => {
  const store = new Map();
  const deps = {
    get: async key => (store.has(key) ? store.get(key) : null),
    set: async (key, value) => { store.set(key, value); },
    fetchText: async () => { throw new Error('offline'); },
    now: () => NOW,
    version: '2.4.0',
  };
  const result = await T.runTelemetry(deps);
  assert.equal(result.counters.length, 3);
  assert.equal(result.sent, 0);
  assert.equal(store.get('plugin_stats_last_day'), day, '上报失败仍保留状态，避免重启后重复计数');
});

test('sendCounters falls back to the second endpoint', async () => {
  const tried = [];
  const sent = await T.sendCounters(['songloft-tag-installs'], async url => {
    tried.push(url);
    if (url.includes('mileshilliard')) throw new Error('primary down');
    return { ok: true };
  });
  assert.equal(sent, 1);
  assert.equal(tried.length, 2);
  assert.match(tried[1], /countapi\.xyz/);
});
