# 2026-11-30 Issue 处理与主程序缺陷上报

## 目标

清理插件仓库积压 issue，把主程序侧缺陷转到 songloft 仓库跟踪，并在功能建议下给出排期答复。

## 插件仓库（songloft-plugin-tag）

| Issue | 处理 | 依据 |
|---|---|---|
| [#25 封面 URL 拼接导致图裂](https://github.com/songloft-org/songloft-plugin-tag/issues/25) | 已关闭 `completed` + 说明 | 咪咕绝对 URL 不再拼域名（PR #24）；`dlCover` 改取 `/covers/:id` 候选并按 `file_write` 汇报 |
| [#21 点「忽略」无反应](https://github.com/songloft-org/songloft-plugin-tag/issues/21) | 已关闭 `completed` + 说明 | `batchIgnore` 现在落 `scraped_done` 并移出待校对；采纳问题指向 #426 |
| [#23 高分屏显示过小](https://github.com/songloft-org/songloft-plugin-tag/issues/23) | 已关闭 `completed` + 说明 | 宽屏 + 高 DPR 分档 zoom（1.15x/1.3x） |
| [#22 功能建议](https://github.com/songloft-org/songloft-plugin-tag/issues/22) | 已回复，保持 open | 承诺 2.4.1 加 loading 反馈与「批量写入项」开关，并请作者选落点（A 设置默认 + 工具栏覆盖 / B 每次弹窗） |
| [#18 无法使用整理功能](https://github.com/songloft-org/songloft-plugin-tag/issues/18) | 已说明，保持 open | 插件侧已做本地 dry-run 兜底；执行受阻于主程序 #602 |

PR [#24](https://github.com/songloft-org/songloft-plugin-tag/pull/24)：推送后 GitHub 自动标记 `merged`（2026-11-30 14:08Z），leonzy 进入 Contributors（13 次提交）。

## 主程序仓库（songloft-org/songloft）

| Issue | 标题 | 关键证据 |
|---|---|---|
| [#602](https://github.com/songloft-org/songloft/issues/602) | 目录整理：源路径重复拼接 `music_path` + 缺 `/songs/organize/preview` | `POST /api/v1/songs/organize` 返回 `rename /app/music/app/music/…`，而 `file_path` 本身已是 `/app/music/…` |
| [#603](https://github.com/songloft-org/songloft/issues/603) | `/api/v1/version` 返回 2.8.2 而二进制为 v2.13.13 | 同容器内 `--version` 与 HTTP 接口不一致，`git_commit`/`build_time` 均为 `unknown` |

两条 issue 均通过 API 创建（标题/正文/复现步骤/证据齐全），因 token 权限限制**未能添加标签**（labels 写接口 403），需人工补 `bug`。

## 验证

- 逐条 `GET /issues/{n}` 确认 `state=closed, state_reason=completed`（#25/#21/#23）
- `GET /issues/22/comments` 与 `/issues/comments/{id}` 确认回复正文完整（614 字）
- 主程序 issue #602/#603 通过 `GET /issues/{n}` 确认 open、标题与正文正常

## 踩坑与决策

1. **GitHub API 列表有缓存**：刚关闭的 issue 仍出现在 `?state=open` 列表，加随机参数或直接按编号查询才准确。
2. **labels 写权限缺失**：建 issue 成功但 `POST /issues/{n}/labels` 返回 403，改为提示人工补标签。
3. **关闭依据要可验证**：每条关闭都对应到具体提交/代码位置（见上表），避免「说修了」但无落地。

## 遗留与下一步

- #18 依赖 #602 修复后复测
- #22 待 2.4.1 实现后再关闭
- #426 等待用户提供 404 的实际 URL/日志
- 插件仓库 #25/#21/#23 的 bug 标签需人工补（若有对应标签）
