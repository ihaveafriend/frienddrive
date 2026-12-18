# Changelog

All notable changes to **FriendDrive（朋友够够盘）** will be documented in this file.

The format follows [Semantic Versioning](https://semver.org/).

## [v0.1.0] - 2026-12-19

### Added / 新增功能
- **Multi-Account Unified Gallery（多网盘合一相册）**: Apple Photos–style mobile-first web UI combining multiple Google Drive accounts into one chronological photo & video library.
- **Zero-Bandwidth Server-Side Transfer（云端直传搬家）**: Account A → B transfer via Google Drive `permissions.create` + `files.copy` + byte-size verification + recoverable `trashed: true` + permission revoke.
- **Cross-Drive MD5 Dedupe（跨盘 MD5 秒去重）**: Metadata-only exact duplicate detection across all mounted accounts with one-click smart keep.
- **Global Large-File Leaderboard（跨账号大文件排行榜）**: Unified size-sorted view with drive pills, media filters, inline preview, and batch trash/move.
- **Drive Lifecycle & Expiry Badges（网盘到期状态标签）**: Per-drive quota bar, expiry date, status labels (`正常 / 即将到期 / 已停 Pro / 停止免费 / 待迁出`), and one-click `迁出此盘`.
- **Built-in Demo Mode（开箱即用演示模式）**: 4 sample drives with generated photos and H.264 demo videos so every screen works before connecting Google OAuth.
- **Documentation & Media（完整文档与演示素材）**: Bilingual code comments across 31 source files, bilingual `ARCHITECTURE.md`, hero banner, 5 mobile screenshots, and 33-second walkthrough GIF + MP4.
