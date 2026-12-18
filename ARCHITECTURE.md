# FriendDrive 架构与维护指南 / Architecture & Maintenance Guide

> 写给低成本 AI 维护者：先读本文件，再只打开需要改的文件，节省 token。
> For low-cost AI maintainers: read this first, then open only the file you need to change, to save tokens.
>
> 每个源码文件顶部都有中英双语说明（职责 / 依赖 / 约束）。
> Every source file starts with a bilingual header (Purpose / Dependencies / Invariants).

## 1. 这是什么 / What this is

- FriendDrive 是自托管、移动端优先的多网盘聚合与清理工具：相册、大文件排行、跨盘 MD5 去重、服务器端跨账号迁移。
  FriendDrive is a self-hosted, mobile-first multi-cloud aggregator and cleaner: gallery, large-file ranking, cross-drive MD5 dedupe, server-side cross-account transfer.
- 技术栈 / Stack: Node.js >= 22 (ES modules), Express, better-sqlite3, 原生前端（无框架）/ vanilla frontend (no framework).
- 运行 / Run: `npm install && npm start`（默认 / default http://localhost:8787）。测试 / Test: `npm test`.

## 2. 文件地图 / File map

### src/（后端 / backend）
| 文件 / File | 作用 / Role |
|---|---|
| `src/index.js` | 进程入口：建上下文、监听端口、优雅退出 / Entry: build context, listen, graceful shutdown |
| `src/context.js` | 组装 ctx {db, config, fetchImpl, now, registry}，首次运行写入演示数据 / Builds ctx, seeds demo on first run |
| `src/config.js` | 环境变量 + 覆盖项 → 配置对象 / Env + overrides -> config object |
| `src/db.js` | 打开 SQLite、建表、settings 读写 / Open SQLite, schema, settings get/set |
| `src/util.js` | 工具函数、状态枚举、httpError、本地 Range 读取 / Helpers, status enum, httpError, local Range reads |
| `src/registry.js` | provider → 适配器注册表；给 Google 适配器注入 SQLite 访问 / Provider -> adapter registry; injects SQLite access into Google adapter |
| `src/adapters/interface.js` | StorageAdapter 契约与校验 / StorageAdapter contract and validation |
| `src/google/adapter.js` | Google Drive API v3 适配器 / Google Drive API v3 adapter |
| `src/google/oauth.js` | Google OAuth 授权链接、换码、刷新令牌 / Google OAuth URL, code exchange, token refresh |
| `src/demo/adapter.js` | 用 demo_* 表模拟远端网盘 / Simulates remote drives with demo_* tables |
| `src/demo/catalog.js` | 演示盘、素材、摆放的静态数据 / Static demo drives, media, placements |
| `src/demo/seed.js` | 首次启动写入演示数据（只一次）/ Seeds demo data on first start (once) |
| `src/services/sync.js` | 同步：远端文件 → files 索引，刷新配额 / Sync: remote files -> files index, refresh quota |
| `src/services/library.js` | 只读查询与前端对象转换 / Read queries and UI object presentation |
| `src/services/mutate.js` | 回收站、跨盘迁移及失败回滚 / Trash, cross-drive transfer and rollback |
| `src/services/dedupe.js` | MD5 重复分组与“保留最佳” / MD5 duplicate groups and keep-best |
| `src/services/drives.js` | 网盘状态、演示开关、OAuth 连接、bootstrap / Drive status, demo toggle, OAuth connect, bootstrap |
| `src/http/app.js` | Express 路由、媒体代理、错误处理、静态文件 / Express routes, media proxy, errors, static files |

### public/（前端 / frontend）
| 文件 / File | 作用 / Role |
|---|---|
| `public/index.html` | 单页外壳容器 / SPA shell containers |
| `public/js/i18n.js` | 中英文文案字典 window.FriendDriveI18n / zh/en string dictionary |
| `public/js/app.js` | 状态、渲染四个标签页、查看器、事件委托、API 调用 / State, four tabs, viewer, delegated events, API calls |
| `public/css/app.css` | 仿 Apple Photos 的样式 / Apple Photos-like styling |

### tests/
| 文件 / File | 作用 / Role |
|---|---|
| `tests/helpers.js` | 临时目录、启动应用、API 请求 / Temp dirs, app startup, API client |
| `tests/mock-google.js` | 内存版 Google API，记录调用顺序 / In-memory Google API recording call order |
| `tests/adapter-contract.test.js` | 所有适配器的契约测试（3 项）/ Contract tests for all adapters (3 tests) |
| `tests/db.test.js` | SQLite 持久化、品牌名（2 项）/ SQLite persistence, brand name (2 tests) |
| `tests/demo-api.test.js` | 演示模式端到端 HTTP（1 项）/ Demo-mode end-to-end HTTP (1 test) |
| `tests/dedupe.test.js` | 去重与保留最佳（1 项）/ Dedupe and keep-best (1 test) |
| `tests/drive-status.test.js` | 状态、到期日、演示隐藏（2 项）/ Status, expiry, demo hiding (2 tests) |
| `tests/large-files.test.js` | 大文件排行（1 项）/ Large-file leaderboard (1 test) |
| `tests/transfer.test.js` | Google A→B 迁移与回滚（3 项）/ Google A->B transfer and rollback (3 tests) |

合计 13 项测试 / 13 tests in total.

## 3. 核心数据流 / Core data flows

1. **同步 / 索引 Sync / index**
   `POST /api/drives/:id/sync` → `syncDrive` → `adapter.listFiles`（逐页 / pages）→ 按 (drive_id, file_id) upsert 到 `files` → 远端消失的行标记 `trashed=1` → `refreshQuota` 更新 `drives`。
   所有列表都读 `files` 索引，不实时访问远端。/ All lists read the `files` index, not the remote live.

2. **大文件排行 Large-file query**
   `GET /api/large-files?driveId=&kind=` → `listLargeFiles` → 未删除 + 演示可见 → `size_bytes DESC`。

3. **跨盘 MD5 去重 Cross-drive MD5 dedupe**
   `GET /api/dedupe` → `findDuplicates`：非空 md5 且未删除、同一 md5 出现 >1 次 → 按 md5 分组 → `chooseBest` 选保留副本。
   保留规则 / Keep rule: 状态更健康（active < expiring < pro_ended < evacuate < free_ended）→ 剩余空间更大 → 文件更大 → 本地 id 更小。
   `POST /api/dedupe/keep` / `keep-all` → 其余副本调用 `trashFiles`（进回收站，可恢复）。

4. **Google A→B 服务器端迁移 Server-side transfer**
   `POST /api/transfer {ids, targetDriveId}` → `transferFile`：
   1) 校验不同盘、同一 provider、源文件仍存在 / validate different drives, same provider, source exists
   2) A `shareFile(B.email, reader)` 临时共享 / temporary share
   3) B `copyFile` 服务器端复制 / server-side copy
   4) B `getFile` 校验副本大小，不一致 → 409 / verify copy size
   5) A `trashFile` 源文件 / trash source
   6) A `revokePermission` 撤销临时共享 / revoke share
   7) 重新同步 A、B / re-sync A and B

   失败时 / On failure: 若源文件尚未删除，删除目标上的副本；始终撤销临时共享。/ if source not yet trashed, trash the copy on target; always revoke the share.
   文件字节不经过本服务器。/ File bytes never pass through this server.

5. **媒体播放 Media streaming**
   浏览器请求 `/api/media/:id/thumb|stream`（:id = 本地 files.id）→ `resolveMedia` → `adapter.getThumbnail / openReadStream`（带令牌、透传 Range）→ `sendStream` 返回 200 / 206 / 416。
   演示文件由 `openLocalRange` 处理 Range。/ Demo files use `openLocalRange` for Range.

## 4. SQLite 表 / Schema overview

| 表 / Table | 关键列 / Key columns | 说明 / Notes |
|---|---|---|
| `settings` | key, value | initialized, demo_enabled, google_client_id, google_client_secret |
| `drives` | id, provider, email, label, color, status, expires_at, quota_bytes, used_bytes | 已挂载网盘（含 demo）/ mounted drives incl. demo |
| `files` | id(本地/local), drive_id, file_id(远端/remote), md5_checksum, size_bytes, media_kind, trashed, parents(JSON) | 跨盘索引 / cross-drive index |
| `demo_accounts` | drive_id, quota_bytes, used_bytes | 演示“远端”配额 / demo remote quota |
| `demo_objects` | drive_id, file_id, md5_checksum, thumbnail_key, media_key, trashed | 演示“远端”文件 / demo remote files |
| `demo_permissions` | id, drive_id, file_id, email, role | 演示临时共享 / demo temporary shares |
| `oauth_tokens` | drive_id, access_token, refresh_token, expiry_ms | 删除 drives 时级联删除 / cascade-deleted with drives |
| `oauth_states` | state, created_ms | OAuth 防 CSRF，15 分钟有效 / CSRF state, 15 min |

- 版本 / Version: `PRAGMA user_version` = 1。结构变更只能追加，并提升版本号。/ Schema changes must be additive and bump the version.
- `files.id` ≠ `files.file_id`：API 和前端使用本地 id。/ API and UI use the local id.

## 5. 新增 StorageAdapter（如 OneDrive / Dropbox / R2）/ Adding a StorageAdapter

1. 新建 `src/<provider>/adapter.js`，导出一个类，设置 `id`（= `drives.provider`）和 `displayName`。
   Create `src/<provider>/adapter.js` exporting a class with `id` (= `drives.provider`) and `displayName`.
2. 实现 `ADAPTER_METHODS` 全部 10 个方法，返回统一结构（见 `src/adapters/interface.js` 顶部）：
   Implement all 10 `ADAPTER_METHODS`, returning the common shapes (see top of `src/adapters/interface.js`):
   - 文件 / file: `{fileId, name, mimeType, sizeBytes, md5Checksum, thumbnailLink, videoDurationMs, modifiedTime, parents, trashed}`；md5 必须是内容 MD5，否则去重不可用；拿不到就返回 null。/ md5 must be a content MD5 or dedupe cannot use it; return null if unavailable.
   - 列表 / list: `{files, nextPageToken}`；流 / stream: `{statusCode, contentType, contentLength, contentRange, stream}`，Range 请求要返回 206。/ Range requests must return 206.
   - `trashFile` 必须是可恢复的删除。/ `trashFile` must be recoverable.
   - `shareFile` + `copyFile` 实现“目标账号复制源账号共享的文件”；若提供商不支持跨账号复制，可改为服务器中转，但要保持同样的调用语义和返回值。/ share+copy lets the target copy a file shared by the source; if unsupported, relay via server but keep the same call semantics and return values.
3. 在 `src/registry.js` 中 `register(new YourAdapter({...}))`，需要的令牌存储仿照 Google 的 tokenStore。/ Register it in `src/registry.js`; model token storage on Google's tokenStore.
4. 如需连接流程，仿照 Google OAuth 在 `services/drives.js` 和 `http/app.js` 增加路由；前端 `provider.*` 文案加到 `i18n.js`。/ For a connect flow, mirror Google OAuth routes; add `provider.*` strings to i18n.
5. 在 `tests/adapter-contract.test.js` 中对新适配器运行 `exercise(adapter)`。/ Run `exercise(adapter)` for the new adapter in the contract test.
6. 迁移只支持同一 provider 之间；跨 provider 迁移目前会被拒绝（provider_mismatch）。/ Transfer only works within one provider; cross-provider is rejected (provider_mismatch).
7. 运行 `npm test`，必须全部通过（当前 13 项）。/ Run `npm test`; all tests must pass (currently 13).

## 6. 五个不能破坏的要点 / Top 5 pitfalls NOT to break

1. **迁移顺序与回滚 / Transfer order and rollback**：share → copy → verify → trash source → revoke。失败绝不能删除源文件。`tests/transfer.test.js` 断言调用顺序。/ Never delete the source on failure; the test asserts call order.
2. **删除 = 回收站 / Delete = trash**：`files.trashed=1` 只是隐藏，列表必须继续排除 trashed。/ trashed=1 only hides; lists must keep excluding trashed.
3. **演示模式只隐藏不删除 / Demo mode hides, never deletes**：可见性由 `visibilitySql` / `isDemoEnabled` 控制；演示数据只在首次启动写入。/ Visibility is controlled by visibilitySql / isDemoEnabled; demo data is seeded only once.
4. **Range 206 / Range responses**：视频拖动依赖 206 和 `Accept-Ranges: bytes`；不要把 206 改成 200。/ Video seeking needs 206 and `Accept-Ranges: bytes`; do not turn 206 into 200.
5. **状态与品牌一致性 / Status and brand consistency**：五种状态 `active, expiring, pro_ended, free_ended, evacuate` 必须在 util.js、app.js、i18n.js、app.css 中一致；产品名只能是 FriendDrive；前端插入 HTML 必须 `esc()`。/ The five statuses must match across util.js, app.js, i18n.js, app.css; product name is FriendDrive only; escape HTML with `esc()`.

测试命令 / Test command:

```bash
npm test
```

## 7. 维护建议 / Maintenance tips

- 改后端逻辑前先看对应 service 文件顶部注释；改接口先看 `src/http/app.js` 路由注释。/ Before changing backend logic read the service file header; for endpoints read route comments in `src/http/app.js`.
- 改完运行 `npm test`；前端改动另外在手机宽度（390×844）浏览器中检查四个标签页。/ After changes run `npm test`; for UI changes also check the four tabs at phone width (390x844).
- 不要提交 `node_modules/`、`data/`、`.env`（已在 .gitignore）。/ Do not commit `node_modules/`, `data/`, `.env` (gitignored).
