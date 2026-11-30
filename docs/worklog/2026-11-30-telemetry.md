# 2026-11-30 匿名使用统计重做

## 目标

原埋点只有「安装 / 升级」两个计数，且版本号写死为 `2.3.1`；无法回答「多少人还在用」。本次补上 **DAU / MAU / 版本分布**，并给出可关闭开关与隐私说明。

## 设计

计数键（沿用历史键，曲线不断档）：

| 键 | 含义 | 触发 |
|---|---|---|
| `songloft-tag-installs` | 累计安装（每设备 1 次） | 首次运行 |
| `songloft-tag-upgrades` | 累计升级 | 版本号变化 |
| `songloft-tag-ver-<version>` | 版本分布 | 版本号变化 |
| `songloft-tag-active-YYYYMMDD` | 当日活跃（≈DAU） | 每设备每天最多 1 次 |
| `songloft-tag-mau-YYYYMM` | 当月活跃（≈MAU） | 每设备每月最多 1 次 |

流程：读本地状态 → `planTelemetry()` 生成待上报键 → **先落状态再上报** → 逐个请求（4 s 超时，主备端点 `countapi.mileshilliard.com` / `api.countapi.xyz` 自动切换）。

可靠性取舍：**宁可少计，不可多计**。上报失败不回滚状态，重试留给下一天。

## 改动

| 文件 | 内容 |
|---|---|
| `src/telemetry.ts`（新） | `PLUGIN_VERSION`、`planTelemetry`（纯函数）、`sendCounters`、`runTelemetry` |
| `src/main.ts` | `reportStats` 改为调用 `runTelemetry`，并读取 `enable_stats` |
| `src/sources.ts` | `ScraperConfig.enable_stats`（默认 `true`） |
| `static/index.html` | 设置 → 性能优化 → 「匿名使用统计」开关（`tog-stats`） |
| `PRIVACY.md`（新） | 上报/不报内容、存储位置、关闭方式 |
| `README.md`、`CHANGELOG.md` | 使用说明与未发布变更 |
| `tests/telemetry.test.mjs`（新） | 8 项：安装/升级/跨天/跨月/去重/离线/主备切换 |
| `tests/browser-routes.test.mjs` | 适配「按 ID 取详情」 |

版本号统一由 `PLUGIN_VERSION` 提供，**发版时需同步** `package.json`、`plugin.json`。

## 验证

```bash
npm run typecheck   # 通过
npm test            # 66/66 通过（新增 8 项）
npm run build       # 成功，JSC 编译通过（276 KB）
```

远端：`git push` 后 `main = 22ac1b9`，`src/telemetry.ts` / `PRIVACY.md` / `tests/telemetry.test.mjs` 均已在仓库。

未验证：容器内真实上报（当时 Docker Desktop 引擎未运行），留到 2.4.1 发版时一起验。

## 踩坑与决策

1. **跨 realm 断言失败**：vm 中返回的数组与宿主 `Array` 原型不同，`assert/strict` 的 `deepEqual` 会报 “same structure but not reference-equal”；用 `Array.from(...)` 转换后再断言。
2. **超时定时器泄漏**：`Promise.race` 成功后仍留着 4 s 定时器，导致 `node --test` 变慢；在 `finally` 里 `clearTimeout`。
3. **重复计数**：先写 `last_day`/`last_month`/`last_ver` 再发请求，确保同一天多次启动只计一次。
4. **离线静默**：请求失败不重试、不抛错，避免在无外网环境反复打点。

## 遗留与下一步

- 版本仍为 2.4.0（本次不发版）。下次发版：bump `2.4.1` → 更新 `PLUGIN_VERSION`/`package.json`/`plugin.json` → 构建 → 装宿主看日志确认只发一次 → 回写 hash → Release
- 计数依赖第三方 countapi，长期稳定性存疑；若服务失效，仅少计，不影响功能
- 未统计卸载（无法可靠区分「卸载」与「长期未启动」）
