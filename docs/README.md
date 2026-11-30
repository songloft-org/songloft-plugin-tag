# 开发文档索引

本目录记录插件开发的工作记录、关键决策与踩坑，供交接和回溯使用。

## 工作记录（worklog）

| 日期 | 主题 | 说明 |
|---|---|---|
| 2026-11-30 | [PR #24 合并与 v2.4.0 发布](worklog/2026-11-30-pr24-merge-and-release.md) | 合并社区 PR、修复审查遗留、构建并发布 2.4.0 |
| 2026-11-30 | [宿主 v2.13.13 兼容修复](worklog/2026-11-30-host-compat.md) | folders/ids 过滤/预览超时/整理预览缺失 |
| 2026-11-30 | [匿名使用统计重做](worklog/2026-11-30-telemetry.md) | DAU/MAU/版本分布 + 隐私说明 + 可关闭开关 |
| 2026-11-30 | [Issue 处理与主程序缺陷上报](worklog/2026-11-30-issue-handling.md) | 关闭 3 条、回复 1 条、上报主程序 2 条 |

## 约定

- 每个任务一篇，文件名 `YYYY-MM-DD-任务名.md`
- 必含：目标、改动文件与内容、验证命令与结果、踩坑与决策、遗留问题与下一步
- 改完代码要跑 `npm run typecheck`、`npm test`、`npm run build`，结果写进对应记录
- 发版流程见根目录 `AGENTS.md` 与 `CHANGELOG.md`
