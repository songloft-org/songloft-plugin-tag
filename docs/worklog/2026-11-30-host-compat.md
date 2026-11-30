# 2026-11-30 宿主 v2.13.13 兼容修复

## 目标

让合并后的 v2.4.0 在 **正式版** 宿主（Docker `songloft/songloft:2.13.13`）上可用。PR #24 的分页/预览是按 dev 宿主写的，正式版有 4 处差异。

## 宿主事实（实测）

| 项 | 结果 |
|---|---|
| 镜像内 `--version` | `v2.13.13`，commit `57a9f6b8`，构建 2026-11-21 |
| `GET /api/v1/version` | 返回 `2.8.2`（**宿主 bug**，见主程序 issue #603） |
| `GET /api/v1/songs/folders` | **不存在**（400，空 body） |
| `GET /api/v1/songs?ids=…` | 200，但**忽略 ids/id 过滤**，返回默认列表 |
| `POST /api/v1/songs/organize/preview` | **404** |
| `POST /api/v1/songs/organize` | 存在，但源路径被拼两次 `music_path`（见 issue #602） |
| `GET /api/v1/songs?keyword=&type=` | 正常（keyword/type 生效） |

## 改动

`src/browser.ts`

- `directoryPage`：先试 `/songs/folders`，失败一次后置 `foldersUnavailable`，改走 `legacyDirectory()`：用 `path_prefix` 拉取后解析 `file_path`，生成「直接子目录 + 直接歌曲」，并缓存 30 s
- `musicRoot()`：用第一首本地歌曲的 `file_path` 推导音乐根目录（缓存）
- `songsByIds()`：校对页改为按 ID 逐个取 `/api/v1/songs/{id}`（并发 6），替代被忽略的 `?ids=` 与 `/songs/batch`；单曲失败只跳过该条

`src/main.ts`

- `/scrape/preview/:id` 重写：不再复用 `doScrape` 全链路（AcoustID + 多源重试会超过宿主 60 s 代理超时 → 504），改为单轮并发 + 英文源 key 评分 + `source_label` + genre/year/track
- `/organize/preview`：宿主返回 404 时本地 dry-run（`old_path` 由 `file_path` 去掉 `/music/` 前缀得到，`status` 为 `ok`/`skip`，附 `fallback:true`）

`static/index.html`

- Diff 面板改用 `source_label`（中文显示），候选卡同步
- 整理预览/执行：全跳过或空结果时提示首个具体原因

## 验证

```bash
npm run typecheck            # 通过
npm test                     # 66 项通过（含 8 项 telemetry 之外的 browser 用例）
npm run build                # 成功
```

宿主侧实测：

- `/browse?limit=3` → 200，返回 475 首中的前 3 首
- `/browse/stats` → `{total:475, green:4, yellow:470, red:1}`
- `/browse/review?kind=yellow&limit=2` → 200（按 ID 取详情生效）
- `/scrape/preview/476` → 200，1.5 s / 20 条
- `/organize/preview`（`{items:[…]}`）→ 200，返回 `changes:[{status:"ok", fallback:true}]`

## 踩坑与决策

1. **不要用 `/songs/batch` 或 `?ids=`**：2.13.13 静默忽略过滤条件，会把全库前 N 首当成结果，导致校对页张冠李戴。
2. **预览不能走 `doScrape`**：宿主对插件请求有约 60 s 代理超时，AcoustID + 5 源重试会 504；预览保持轻量（只做一轮文本搜索），指纹候选交给 `/scrape/prepare/:id`（手动流程用）。
3. **`legacyDirectory` 的 1000 条上限**：`path_prefix` 单次最多 1000 首，超大目录可能截断；当前实现只用于目录树与短目录，已够用，必要时改分页累计。
4. **整理执行仍会被宿主打断**：源路径 `music_path + file_path` 双拼属主程序缺陷，插件只能如实回报错误，不重试。

## 遗留与下一步

- 等主程序修 #602（organize 路径）后，复测 `#18` 并关闭
- 宿主修 #603（版本接口）前，`minHostVersion` 判断不能依赖 `/api/v1/version`
- 若后续宿主提供 `folders`，`foldersUnavailable` 只在进程内记忆，重启后会重新尝试
