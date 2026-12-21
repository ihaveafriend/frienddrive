# Changelog

All notable changes to **FriendDrive（朋友够够盘）** will be documented in this file.

The format follows [Semantic Versioning](https://semver.org/).

## [v0.1.1] - 2026-12-21

### Why this release / 本次发版原因
- Thumbnails on the live site (drive.richlife.top) broke: almost every photo and video showed a broken image (502). This release fixes the thumbnail design so thumbnails keep working after Google's links expire.
- 线上（drive.richlife.top）的缩略图坏了，几乎所有照片和视频都显示坏图（502）。本次发版修正缩略图的设计，让 Google 链接过期后缩略图仍然正常。

### What we did wrong / 我们做错的地方
- **Original design**: Google Drive `thumbnailLink` is a short-lived link (Google says typically a few hours), but FriendDrive saved it in SQLite during sync and kept reusing it as if it were a permanent address. Once the links expired, thumbnail requests failed with 502. The first thumbnail failure in the logs was 2026-12-19 13:05 (SGT), about 5 hours after the main account was connected.
- **原来的设计**：Google Drive 的 `thumbnailLink` 是短期链接（Google 说明通常只有几个小时有效），但 FriendDrive 在同步时把它存进 SQLite，之后一直当长期地址重复使用。链接过期后缩略图请求就返回 502。日志里第一次缩略图失败是 2026-12-19 13:05（新加坡时间），距主号连上约 5 小时。
- **The 2026-12-21 19:25 (SGT) fix was only a stopgap**: when the stored link failed it asked Google for a fresh link and retried, and returned a placeholder if that also failed. It did not save the fresh link, so every view still tried the stale stored link first and could fail once before recovering. It also added an extra failed request each time.
- **2026-12-21 19:25（新加坡时间）的修复只是临时方案**：存的链接失败时，它会向 Google 要一条新链接重试，再失败就返回占位图。但它没有保存新链接，所以每次查看仍然先用那条过期的旧链接，可能先失败一次才恢复，而且每次都多一次失败的请求。

### Fixed / 修复
- **Thumbnail cache（缩略图服务器缓存）**: Thumbnails are cached on our server under `<dataDir>/thumb-cache`, keyed by file and content version (`modified_time` + `md5`). If a valid cached image exists, it is served directly. Otherwise FriendDrive asks Google for the current `thumbnailLink` by file id, downloads it, stores the image, and returns it. The stored `thumbnailLink` is no longer used as an address. If Google cannot provide a thumbnail, the placeholder SVG is returned and not cached. Demo drives are unchanged.
- **缩略图服务器缓存**：缩略图缓存在我们服务器的 `<dataDir>/thumb-cache`，按文件和内容版本（`modified_time` + `md5`）判断是否有效。有有效缓存就直接返回；没有就按文件 id 向 Google 要当前的 `thumbnailLink`，下载后保存并返回。数据库里存的 `thumbnailLink` 不再当作地址使用。Google 给不出缩略图时返回占位 SVG，占位图不缓存。演示盘不受影响。

## [v0.1.0] - 2026-12-19

### Added / 新增功能
- **Multi-Account Unified Gallery（多网盘合一相册）**: Apple Photos–style mobile-first web UI combining multiple Google Drive accounts into one chronological photo & video library.
- **Zero-Bandwidth Server-Side Transfer（云端直传搬家）**: Account A → B transfer via Google Drive `permissions.create` + `files.copy` + byte-size verification + recoverable `trashed: true` + permission revoke.
- **Cross-Drive MD5 Dedupe（跨盘 MD5 秒去重）**: Metadata-only exact duplicate detection across all mounted accounts with one-click smart keep.
- **Global Large-File Leaderboard（跨账号大文件排行榜）**: Unified size-sorted view with drive pills, media filters, inline preview, and batch trash/move.
- **Drive Lifecycle & Expiry Badges（网盘到期状态标签）**: Per-drive quota bar, expiry date, status labels (`正常 / 即将到期 / 已停 Pro / 停止免费 / 待迁出`), and one-click `迁出此盘`.
- **Built-in Demo Mode（开箱即用演示模式）**: 4 sample drives with generated photos and H.264 demo videos so every screen works before connecting Google OAuth.
- **Documentation & Media（完整文档与演示素材）**: Bilingual code comments across 31 source files, bilingual `ARCHITECTURE.md`, hero banner, 5 mobile screenshots, and 33-second walkthrough GIF + MP4.
