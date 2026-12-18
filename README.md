# FriendDrive

![FriendDrive](docs/screenshots/frienddrive-hero.jpg)

FriendDrive is a self-hosted, mobile-first web app that makes a pile of cloud drives feel like Apple Photos — and then helps you take the pile apart.

Point it at one Google account or several. It indexes file id, name, type, size, MD5, thumbnail, video duration, modified time, and parents into a local SQLite file. You get one photo grid, one global large-file leaderboard, and exact duplicate groups that span every mounted drive. Moving a file from Google account A to Google account B happens on Google's servers: share, copy, verify the size, trash the original, revoke the share. The bytes never cross your VPS.

No Redis. No external database. No native app. `npm install && npm start`, or `docker compose up -d`.

## Highlights

- **Photos, the way a phone does it.** Frosted sticky header, rounded thumbnail grid, video duration badges, a colored dot for the drive that holds each item, and a full-screen viewer with swipe, keyboard arrows, and inline HTML5 video over HTTP Range streaming.
- **Four jobs, one bottom bar.** 相册 Photos, 大文件 Large Files, 去重 Dedupe, 网盘 Drives. The interface defaults to Simplified Chinese and switches to English from the header.
- **A real Google Drive adapter.** Multi-account OAuth 2.0, automatic refresh, trash (`trashed: true`), authenticated thumbnail proxy, and Range-aware media proxy.
- **Zero-bandwidth A → B transfer.** Account A grants Account B `reader`, Account B calls `files.copy`, FriendDrive checks the copy's size, then A trashes the original and deletes the temporary permission.
- **Cross-drive MD5 dedupe.** Nothing is downloaded to compare. Groups show reclaimable space and which drive holds each copy. One click keeps the copy on the healthiest, roomiest drive and trashes the rest.
- **Large-file leaderboard.** Every mounted drive, sorted by size, with drive pills, media-type filters, instant preview, and multi-select trash or move.
- **Drive status you can edit.** Capacity bar, account, and a badge: 正常 Active, 即将到期 Expiring Soon, 已停 Pro Pro Ended, 停止免费 Free Tier Ended, 待迁出 Evacuate, plus an expiry date and a 迁出此盘 shortcut.
- **Demo mode, on by default.** Four sample drives (a nearly full 15 GB Main, a healthy 2 TB Pro Drive A, a 2 TB Pro Drive B that is expiring, and a Legacy drive marked 停止免费) with locally generated photos and playable H.264 clips. Every screen works before you create a Google client.

## Interface

Demo mode at a phone width. Simplified Chinese is the default; the header switches to English immediately.

| Photos | Large files |
| --- | --- |
| ![Photos grid](docs/screenshots/photos.png) | ![Large-file leaderboard](docs/screenshots/large.png) |
| Dedupe | Drives |
| ![Cross-drive duplicates](docs/screenshots/dedupe.png) | ![Drive status badges](docs/screenshots/drives.png) |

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
