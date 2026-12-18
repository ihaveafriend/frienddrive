# FriendDrive（朋友够够盘）

![FriendDrive](docs/screenshots/frienddrive-hero.jpg)

**FriendDrive（朋友够够盘）是一个开源自托管的“多 Google Drive 合并管理工具”**（网页版，手机浏览器直接用，不用装 App）：把你手里好几个谷歌云盘合在一起，变成一个像 Apple Photos 的统一相册和文件大管家。

FriendDrive is a self-hosted, mobile-first web app that merges multiple Google Drive accounts into one Apple Photos–style gallery and multi-cloud file manager.

它把所有挂载账号的文件元数据（ID、文件名、类型、大小、MD5、缩略图、视频时长、修改时间）索引到本地 SQLite，无需 Redis、无需外部数据库、无需装 App。跨账号搬运文件全程在 Google 云端直拷（分享 → 复制 → 校验大小 → 原文件进回收站 → 撤销分享），**零 VPS 流量、零手机存储占用**。

No Redis. No external database. No native app. `npm install && npm start`, or `docker compose up -d`. See [`ARCHITECTURE.md`](ARCHITECTURE.md) for the bilingual architecture guide.

---

## Demo Walkthrough / 操作演示视频

> 打开即用内置演示模式（4 个模拟网盘 + 本地生成的照片与可播放视频），不用先配 Google API 就能体验全部界面。

| 完整操作演示动图（33 秒） | 高清 MP4 演示视频 |
| :---: | :---: |
| ![FriendDrive Walkthrough](docs/media/frienddrive-demo.gif) | [点击查看 / 下载 `frienddrive-demo.mp4`](docs/media/frienddrive-demo.mp4) |

---

## Core Features / 完整功能一览

- **多网盘合一（Multi-Account Unified Gallery）**：把多个 Google Drive 账号合并成一个统一的手机相册和文件库，按时间线混刷照片与视频，每个条目带彩色圆点标明所在网盘。
- **Apple Photos 风格手机体验（Mobile-First Apple Photos UI）**：毛玻璃吸顶顶栏、圆角缩略图网格、视频时长角标、全屏灯箱（支持滑动切换、键盘方向键、HTTP Range 流式播放视频）。底部四大核心入口：**相册 Photos / 大文件 Large Files / 去重 Dedupe / 网盘 Drives**，默认简体中文，顶栏一键切换英文。
- **云端直传不走流量（Zero-Bandwidth A → B Transfer）**：A 账号向 B 账号临时授权只读 → B 账号调用 Google Drive `files.copy` 云端直拷 → 校验副本字节大小一致 → A 账号移入回收站并撤销临时权限。字节不经过你的 VPS 或手机。
- **跨盘 MD5 秒去重（Cross-Drive MD5 Dedupe）**：无需下载任何文件内容，直接按 Google Drive 返回的 MD5 找出跨账号完全相同的文件组，统计可释放空间；一键保留状态最健康、剩余空间最多的网盘副本，其余全部移入回收站（可恢复）。
- **跨账号大文件排行榜（Global Large-File Leaderboard）**：把所有挂载网盘的文件按体积从大到小统一排行，支持按网盘胶囊和媒体类型筛选、即时预览、多选批量移入回收站或跨盘迁移。
- **网盘生命周期与到期标签（Drive Health & Expiry Badges）**：每个账号独立显示容量进度条、到期日期与状态标签（`正常 Active` / `即将到期 Expiring Soon` / `已停 Pro Pro Ended` / `停止免费 Free Tier Ended` / `待迁出 Evacuate`），并提供 **一键迁出此盘** 快捷入口。
- **真实 Google Drive 适配器 & 可扩展架构（Real Google Drive Adapter + `StorageAdapter`）**：内置多账号 OAuth 2.0、自动刷新 Token、回收站安全删除、鉴权缩略图代理和 Range 流媒体代理；所有上层能力面向 `StorageAdapter` 接口开发，方便扩展 Dropbox / OneDrive / R2 / WebDAV / rclone。
- **开箱即用演示模式（Demo Mode by Default）**：未绑定任何真实账号前自动启用演示库（15 GB 即将爆满的主盘、2 TB 健康的 Pro 盘 A、即将到期的 Pro 盘 B、停止免费的旧盘），所有按钮和搬家流程均可真实跑通。

---

## Mobile Screenshots / 手机端全部界面截图

Demo mode at a phone width. Simplified Chinese is the default; the header switches to English immediately.

| 相册网格 Photos | 全屏播放灯箱 Viewer |
| :---: | :---: |
| ![Photos grid](docs/screenshots/photos.png) | ![Fullscreen video viewer](docs/screenshots/viewer.png) |
| 大文件排行 Large Files | 跨盘 MD5 去重 Dedupe |
| ![Large-file leaderboard](docs/screenshots/large.png) | ![Cross-drive duplicates](docs/screenshots/dedupe.png) |
| 网盘容量与状态标签 Drives | |
| ![Drive status badges](docs/screenshots/drives.png) | |

---

## Quickstart

Node.js 22 or newer.

```bash
npm install
npm start
```

Open http://localhost:8787. You land in the demo library. No environment file is required.

```bash
npm test
```

## Docker

```bash
docker compose up -d
```

The stack publishes port **8787** and stores SQLite, including OAuth tokens and the client secret you paste in the wizard, in the `frienddrive-data` volume. Set `PUBLIC_BASE_URL` in `docker-compose.yml` to the origin users actually type, because that origin is the Google redirect URI.

Copy `.env.example` to `.env` if you prefer environment variables over the wizard. The wizard wins once you save credentials in the browser.

## Bring your own Google OAuth

FriendDrive does not ship a shared Google client. In **网盘 / Drives**:

1. In Google Cloud Console, enable **Google Drive API**.
2. Configure the OAuth consent screen as **External** and leave the publishing status on **Testing**. Add every Gmail address you will connect as a test user. Testing mode is enough for a personal server; Google will only issue tokens to those users.
3. Create an OAuth client ID of type **Web application**.
4. Add the redirect URI shown in the wizard. Locally it is `http://localhost:8787/api/oauth/google/callback`.
5. Paste the client ID and client secret and save. They are written to SQLite on this machine, not to a `.env` file.
6. Connect an account. Repeat the connection to mount another Gmail. Each account is its own drive, with its own quota, status badge, and expiry date.

Scopes requested: `openid`, `email`, and `https://www.googleapis.com/auth/drive`. The Drive scope is what lets FriendDrive list the library, trash files, share a file to the other account, and `files.copy` it. Tokens are refreshed automatically when they are inside a minute of expiry.

## Server-side transfer

```mermaid
sequenceDiagram
  participant App as FriendDrive
  participant A as Google Drive A
  participant B as Google Drive B
  App->>A: permissions.create role=reader, notify=false
  App->>B: files.copy
  App->>B: files.get, compare size
  App->>A: files.update trashed=true
  App->>A: permissions.delete
```

If the copied size does not match, FriendDrive trashes the bad copy, revokes the share, and leaves the original in place. Demo drives run the same share → copy → verify → trash → revoke sequence against the local catalog, so the buttons work before Google is connected. A move between a demo drive and a Google drive is rejected: both ends have to speak the same provider.

## Drive status

Status and expiry live on the drive record in SQLite. They are your labels, not Google's. The dedupe rank uses them:

1. 正常 Active
2. 即将到期 Expiring Soon
3. 已停 Pro Pro Ended
4. 待迁出 Evacuate
5. 停止免费 Free Tier Ended

Ties go to the drive with more free quota, then to the larger copy. **迁出此盘** only flips the badge to Evacuate and jumps you to that drive's large files. It does not delete anything.

## Demo mode

With no real drive connected, demo mode is on. Turn it off any time from Drives; the sample rows stay in SQLite and come back when you turn it on. Sample photos and short H.264 videos are generated by `python3 scripts/generate-demo-media.py` (ffmpeg) and committed under `assets/demo`, so a normal install does not need ffmpeg.

Indexed sizes in the demo are realistic library sizes (an 18.4 GB archive, an 8.6 GB 4K duplicate, and so on). Playback streams the short local sample, which is what makes the viewer work without downloading anyone's real footage.

## StorageAdapter

Everything above the drivers talks to one interface, `src/adapters/interface.js`. Register another provider and the grid, leaderboard, dedupe, and transfer flow pick it up.

| Method | Job |
| --- | --- |
| `listAccounts()` | Mounted accounts for this provider |
| `refreshToken(account)` | Return a usable access token, refreshing if needed |
| `listFiles(account, { pageToken })` | Page of remote files |
| `getFile(account, fileId)` | One file, including `sizeBytes` and `trashed` |
| `getQuota(account)` | `{ limitBytes, usedBytes }` |
| `getThumbnail(account, file)` | Authenticated image bytes |
| `openReadStream(account, file, rangeHeader)` | `200` or `206` byte stream |
| `trashFile(account, fileId)` | Recoverable delete |
| `shareFile(account, fileId, email, role)` | `{ permissionId }` |
| `revokePermission(account, fileId, permissionId)` | Drop that grant |
| `copyFile(account, fileId, { name })` | Server-side copy into this account |

A remote file is `{ fileId, name, mimeType, sizeBytes, md5Checksum, thumbnailLink, videoDurationMs, modifiedTime, parents }`. `md5Checksum` is the dedupe key. Providers that do not offer an MD5 can leave it null and those files simply will not form duplicate groups.

`src/demo/adapter.js` and `src/google/adapter.js` are the two implementations. A Dropbox, OneDrive, R2, WebDAV, or rclone adapter is the same class shape registered from `src/registry.js`.

## Layout

```
src/adapters/interface.js   StorageAdapter contract
src/google/adapter.js       Drive API v3
src/demo/                   Sample catalog and adapter
src/services/               Index, dedupe, transfer, drive status
src/http/app.js             JSON API and media proxy
public/                     Mobile-first interface
assets/demo/                Generated sample media
```

The API of note: `GET /api/bootstrap`, `GET /api/library`, `GET /api/large-files`, `GET /api/dedupe`, `POST /api/trash`, `POST /api/transfer`, `POST /api/dedupe/keep`, `PATCH /api/drives/:id`, `POST /api/drives/:id/evacuate`, `GET /api/media/:id/thumb`, `GET /api/media/:id/stream`.

## Security

FriendDrive is a single-user server. It does not have its own login. Do not publish port 8787 on the open internet without a reverse proxy that authenticates you. The Google client secret and refresh tokens sit in the SQLite file under `DATA_DIR`; protect that file the way you would protect a password database.

Trash is recoverable on Google (the file is flagged `trashed`, not permanently deleted). Dedupe and the leaderboard never download file bodies. Thumbnails and video playback do, because that is the point of those views.

## License

MIT. See [LICENSE](LICENSE).
