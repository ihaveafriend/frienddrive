# Changelog

All notable changes to **FriendDrive（朋友够够盘）** will be documented in this file.

The format follows [Semantic Versioning](https://semver.org/).

## [v0.1.1] - 2026-12-21

### Fixed / 修复
- **Thumbnail cache（缩略图服务器缓存）**: Google Drive `thumbnailLink` values expire after a few hours, and the stored link was reused, so thumbnails later failed with 502. FriendDrive now caches thumbnail images under `<dataDir>/thumb-cache`, keyed by file and content version (`modified_time` + `md5`). On a cache miss it asks Google for the current `thumbnailLink` by file id, downloads it, and stores the image. If Google cannot provide a thumbnail, the placeholder SVG is returned and not cached. Demo drives are unchanged.
- **缩略图服务器缓存**：Google Drive 的 `thumbnailLink` 几小时后就会过期，旧代码一直复用数据库里存的链接，导致缩略图后来变成 502。现在把缩略图图片缓存到 `<dataDir>/thumb-cache`，按文件和内容版本（`modified_time` + `md5`）判断是否有效。缓存未命中时按文件 id 向 Google 要当前的 `thumbnailLink` 并下载、保存。Google 给不出缩略图时返回占位 SVG，占位图不缓存。演示盘不受影响。

## [v0.1.0] - 2026-12-19

### Added / 新增功能
- **Multi-Account Unified Gallery（多网盘合一相册）**: Apple Photos–style mobile-first web UI combining multiple Google Drive accounts into one chronological photo & video library.
- **Zero-Bandwidth Server-Side Transfer（云端直传搬家）**: Account A → B transfer via Google Drive `permissions.create` + `files.copy` + byte-size verification + recoverable `trashed: true` + permission revoke.
- **Cross-Drive MD5 Dedupe（跨盘 MD5 秒去重）**: Metadata-only exact duplicate detection across all mounted accounts with one-click smart keep.
- **Global Large-File Leaderboard（跨账号大文件排行榜）**: Unified size-sorted view with drive pills, media filters, inline preview, and batch trash/move.
- **Drive Lifecycle & Expiry Badges（网盘到期状态标签）**: Per-drive quota bar, expiry date, status labels (`正常 / 即将到期 / 已停 Pro / 停止免费 / 待迁出`), and one-click `迁出此盘`.
- **Built-in Demo Mode（开箱即用演示模式）**: 4 sample drives with generated photos and H.264 demo videos so every screen works before connecting Google OAuth.
- **Documentation & Media（完整文档与演示素材）**: Bilingual code comments across 31 source files, bilingual `ARCHITECTURE.md`, hero banner, 5 mobile screenshots, and 33-second walkthrough GIF + MP4.
