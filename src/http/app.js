/**
* 职责：Express HTTP 层：JSON API、Google OAuth 跳转/回调、媒体缩略图与流、静态前端。
* Purpose: Express HTTP layer: JSON API, Google OAuth start/callback, media thumbnails and streams, static frontend.
* 依赖 / Dependencies: express, services/*, google/oauth.js, db.js, util.js.
* 约束：路由只做参数整理和调用 service，不写业务逻辑；错误统一为 {error:{code,message}}。
* Invariants: routes only parse input and call services, no business logic; errors are always {error:{code,message}}.
* 注意：路由顺序重要——/api 404 必须在所有 API 路由之后、静态文件之前；媒体 URL 中的 :id 是本地 files.id。
* Note: route order matters: the /api 404 must come after all API routes and before static files; :id in media URLs is the local files.id.
*/
import path from 'node:path';
import express from 'express';
import { buildAuthUrl } from '../google/oauth.js';
import { getSetting } from '../db.js';
import {
  bootstrap,
  connectGoogleAccount,
  consumeOAuthState,
  createOAuthState,
  disconnectDrive,
  evacuateDrive,
  oauthPublic,
  saveGoogleApp,
  setDemoEnabled,
  updateDrive,
} from '../services/drives.js';
import { dedupeSummary, keepAllBest, keepGroup } from '../services/dedupe.js';
import { getFileRow, isDemoEnabled, listDrives, listLargeFiles, listLibrary, mustDrive } from '../services/library.js';
import { trashFiles, transferFiles } from '../services/mutate.js';
import { syncDrive, toAccount } from '../services/sync.js';
import { getCachedThumbnail } from '../services/thumb-cache.js';
import { httpError } from '../util.js';

/** 内容安全策略：只允许同源脚本/媒体，禁止外部资源。/ CSP: same-origin scripts/media only, no external resources. */
const CSP = [
  "default-src 'self'",
  "img-src 'self' data:",
  "media-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

/**
* 创建 Express 应用（不监听端口，便于测试）。/ Create the Express app (does not listen, so tests can bind any port).
* @param {object} ctx 应用上下文 / application context. @returns {import('express').Express}
*/
export function createApp(ctx) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);
  // 安全响应头 / Security headers
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('X-Frame-Options', 'SAMEORIGIN');
    res.set('Content-Security-Policy', CSP);
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  // 健康检查，返回产品名 FriendDrive / Health check, returns the product name FriendDrive
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, name: 'FriendDrive' });
  });

  // 首页汇总 + OAuth 配置（不缓存） / Bootstrap summary + OAuth info (not cached)
  app.get('/api/bootstrap', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
      ...bootstrap(ctx.db),
      oauth: oauthPublic(ctx.db, ctx.config, redirectUri(ctx, req)),
    });
  });

  // 网盘列表 / Drive list
  app.get('/api/drives', (_req, res) => {
    res.json({ drives: listDrives(ctx.db, { includeDemo: isDemoEnabled(ctx.db) }) });
  });

  // 相册：照片和视频 / Library: photos and videos
  app.get('/api/library', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ files: listLibrary(ctx.db) });
  });

  // 大文件排行，支持 ?driveId=&kind= / Large-file leaderboard, supports ?driveId=&kind=
  app.get('/api/large-files', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
      files: listLargeFiles(ctx.db, {
        driveId: String(req.query.driveId || ''),
        kind: String(req.query.kind || 'all'),
      }),
    });
  });

  // 去重汇总与分组 / Dedupe summary and groups
  app.get('/api/dedupe', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(dedupeSummary(ctx.db));
  });

  // 批量移到回收站，body {ids} / Batch trash, body {ids}
  app.post('/api/trash', asyncRoute(async (req, res) => {
    const trashed = await trashFiles(ctx, req.body?.ids || []);
    res.json({ trashed, failed: trashed.failed || [] });
  }));

  // 批量迁移，body {ids, targetDriveId}，返回逐项结果 / Batch transfer, body {ids, targetDriveId}, returns per-item results
  app.post('/api/transfer', asyncRoute(async (req, res) => {
    const results = await transferFiles(ctx, {
      ids: req.body?.ids || [],
      targetDriveId: req.body?.targetDriveId,
    });
    res.json({ results });
  }));

  // 去重：保留一份，body {md5, keepId?}；keepId 为空则保留推荐 / Dedupe: keep one copy, body {md5, keepId?}; empty keepId keeps the recommended copy
  app.post('/api/dedupe/keep', asyncRoute(async (req, res) => {
    res.json(await keepGroup(ctx, { md5: req.body?.md5, keepId: req.body?.keepId || null }));
  }));

  // 去重：所有组都保留推荐副本 / Dedupe: keep the recommended copy in all groups
  app.post('/api/dedupe/keep-all', asyncRoute(async (req, res) => {
    res.json({ results: await keepAllBest(ctx) });
  }));

  // 修改网盘状态/到期日/名称 / Update drive status/expiry/label
  app.patch('/api/drives/:id', (req, res) => {
    res.json({
      drive: updateDrive(ctx.db, req.params.id, {
        status: req.body?.status,
        expiresAt: req.body?.expiresAt,
        label: req.body?.label,
      }),
    });
  });

  // 标记网盘为待迁出 / Mark a drive as evacuate
  app.post('/api/drives/:id/evacuate', (req, res) => {
    res.json({ drive: evacuateDrive(ctx.db, req.params.id) });
  });

  // 重新同步一个网盘；演示关闭时演示盘返回 404 / Re-sync one drive; demo drives 404 while demo is off
  app.post('/api/drives/:id/sync', asyncRoute(async (req, res) => {
    const drive = mustDrive(ctx.db, req.params.id);
    if (drive.provider === 'demo' && !isDemoEnabled(ctx.db)) {
      throw httpError(404, 'not_found', 'That drive is hidden while demo mode is off.');
    }
    const result = await syncDrive(ctx, drive);
    res.json(result);
  }));

  // 断开网盘（仅本地记录） / Disconnect a drive (local records only)
  app.post('/api/drives/:id/disconnect', (req, res) => {
    res.json(disconnectDrive(ctx.db, req.params.id));
  });

  // 开关演示模式，返回新的首页汇总 / Toggle demo mode, returns fresh bootstrap
  app.post('/api/demo', (req, res) => {
    const enabled = setDemoEnabled(ctx.db, Boolean(req.body?.enabled));
    res.json({
      ...bootstrap(ctx.db),
      demoEnabled: enabled,
      oauth: oauthPublic(ctx.db, ctx.config, redirectUri(ctx, req)),
    });
  });

  // 保存 Google OAuth 客户端 / Save Google OAuth client
  app.post('/api/oauth/google', (req, res) => {
    res.json(saveGoogleApp(ctx.db, req.body?.clientId, req.body?.clientSecret));
  });

  // 开始 OAuth：生成 state 并跳转 Google 授权页 / Start OAuth: create state and redirect to Google consent
  app.get('/api/oauth/google/start', (req, res) => {
    const redirect = redirectUri(ctx, req);
    const clientId = getSetting(ctx.db, 'google_client_id') || ctx.config.googleClientId;
    const clientSecret = getSetting(ctx.db, 'google_client_secret') || ctx.config.googleClientSecret;
    if (!clientId || !clientSecret) {
      throw httpError(400, 'oauth_not_configured', 'Save a Google OAuth client before connecting.');
    }
    const state = createOAuthState(ctx.db);
    res.redirect(buildAuthUrl({ clientId, redirectUri: redirect, state }));
  });

  // OAuth 回调：校验 state 与 code，成功/失败都跳回 ?oauth=...#drives / OAuth callback: verify state and code; redirects back to ?oauth=...#drives on success or failure
  app.get('/api/oauth/google/callback', asyncRoute(async (req, res) => {
    const redirect = redirectUri(ctx, req);
    if (req.query.error || !req.query.code || !consumeOAuthState(ctx.db, String(req.query.state || ''))) {
      return res.redirect('/?oauth=error#drives');
    }
    try {
      await connectGoogleAccount(ctx, { code: String(req.query.code), redirectUri: redirect });
      return res.redirect('/?oauth=connected#drives');
    } catch {
      return res.redirect('/?oauth=error#drives');
    }
  }));

  // 缩略图代理：浏览器用本地 ID 请求，服务器带令牌去远端取 / Thumbnail proxy: browser requests by local id, server fetches remotely with the token
  app.get('/api/media/:id/thumb', asyncRoute(async (req, res) => {
    const { file, drive, adapter } = resolveMedia(ctx, req.params.id);
    const remote = {
      fileId: file.file_id,
      name: file.name,
      mimeType: file.mime_type,
      thumbnailLink: file.thumbnail_link,
    };
    if (drive.provider === 'demo') {
      sendStream(res, await adapter.getThumbnail(toAccount(drive), remote));
      return;
    }
    // Google 盘：优先用服务器缓存，内容版本变了才重新向 Google 取 / Google drives: serve the server cache unless the content version changed.
    const cached = await getCachedThumbnail({
      dataDir: ctx.config.dataDir,
      file,
      fetchFresh: () => adapter.getThumbnail(toAccount(drive), remote),
    });
    sendStream(res, cached || await adapter.getThumbnail(toAccount(drive), remote));
  }));

  // 媒体流代理：透传 Range 头，支持 206 分段播放 / Media stream proxy: forwards Range, supports 206 partial playback
  app.get('/api/media/:id/stream', asyncRoute(async (req, res) => {
    const { file, drive, adapter } = resolveMedia(ctx, req.params.id);
    const result = await adapter.openReadStream(toAccount(drive), {
      fileId: file.file_id,
      name: file.name,
      mimeType: file.mime_type,
    }, req.headers.range);
    sendStream(res, result);
  }));

  // 未知 API 返回 JSON 404，避免落到前端页面 / Unknown API routes return JSON 404 instead of the UI page
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: { code: 'not_found', message: 'Unknown API route.' } });
  });

  // 静态前端文件 / Static frontend files
  app.use(express.static(ctx.config.publicDir, { index: 'index.html', maxAge: 0, etag: true }));
  // 其他 GET 请求回退到 index.html（前端用 hash 路由） / Other GET requests fall back to index.html (UI uses hash routing)
  app.use((req, res, next) => {
    if (req.method !== 'GET') return next();
    res.sendFile(path.join(ctx.config.publicDir, 'index.html'));
  });

  // 统一错误处理：5xx 记录日志，返回 {error:{code,message}} / Central error handler: logs 5xx, returns {error:{code,message}}
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status || 500;
    if (status >= 500) console.error(error);
    res.status(status).json({
      error: {
        code: error.code || 'internal',
        message: error.message || 'Something went wrong.',
      },
    });
  });

  return app;
}

/** 计算 OAuth 回调地址：优先 PUBLIC_BASE_URL，否则按请求的协议和 Host（支持反向代理）。/ OAuth redirect URI: PUBLIC_BASE_URL if set, else request protocol + host (proxy aware). */
function redirectUri(ctx, req) {
  const base = ctx.config.publicBaseUrl || `${req.protocol}://${req.get('host')}`;
  return `${String(base).replace(/\/$/, '')}/api/oauth/google/callback`;
}

/** 由本地文件 ID 找到文件、网盘和适配器；已删除或隐藏的演示文件返回 404。/ Resolve local file id to file, drive and adapter; trashed or hidden demo files 404. */
function resolveMedia(ctx, id) {
  const file = getFileRow(ctx.db, id);
  if (!file || file.trashed) throw httpError(404, 'not_found', 'File was not found.');
  const drive = mustDrive(ctx.db, file.drive_id);
  if (drive.provider === 'demo' && !isDemoEnabled(ctx.db)) {
    throw httpError(404, 'not_found', 'File was not found.');
  }
  return { file, drive, adapter: ctx.registry.get(drive.provider) };
}

/**
* 把适配器返回的字节流写给浏览器：416 直接结束；否则设置 Accept-Ranges/Content-Range 等头并 pipe。
* Write an adapter byte stream to the browser: 416 ends immediately; otherwise set Accept-Ranges/Content-Range etc. and pipe.
* 客户端断开时销毁源流，避免泄漏连接。/ Destroy the source stream when the client disconnects to avoid leaks.
*/
function sendStream(res, result) {
  if (!result || result.statusCode === 416) {
    res.status(416);
    if (result?.contentRange) res.set('Content-Range', result.contentRange);
    res.end();
    return;
  }
  res.status(result.statusCode || 200);
  res.set('Accept-Ranges', 'bytes');
  res.set('Content-Type', result.contentType || 'application/octet-stream');
  res.set('Content-Disposition', 'inline');
  res.set('Cache-Control', 'private, max-age=3600');
  if (result.contentLength != null) res.set('Content-Length', String(result.contentLength));
  if (result.contentRange) res.set('Content-Range', result.contentRange);
  if (!result.stream) {
    res.end();
    return;
  }
  result.stream.on('error', () => {
    if (!res.headersSent) res.status(500).end();
    else res.destroy();
  });
  res.on('close', () => {
    if (result.stream && !result.stream.destroyed) result.stream.destroy();
  });
  result.stream.pipe(res);
}

/** 包装 async 路由，把 Promise 异常交给错误处理中间件。/ Wrap async routes so rejected promises reach the error middleware. */
function asyncRoute(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}
