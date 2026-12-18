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
import { httpError } from '../util.js';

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

export function createApp(ctx) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('X-Frame-Options', 'SAMEORIGIN');
    res.set('Content-Security-Policy', CSP);
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, name: 'FriendDrive' });
  });

  app.get('/api/bootstrap', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
      ...bootstrap(ctx.db),
      oauth: oauthPublic(ctx.db, ctx.config, redirectUri(ctx, req)),
    });
  });

  app.get('/api/drives', (_req, res) => {
    res.json({ drives: listDrives(ctx.db, { includeDemo: isDemoEnabled(ctx.db) }) });
  });

  app.get('/api/library', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ files: listLibrary(ctx.db) });
  });

  app.get('/api/large-files', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
      files: listLargeFiles(ctx.db, {
        driveId: String(req.query.driveId || ''),
        kind: String(req.query.kind || 'all'),
      }),
    });
  });

  app.get('/api/dedupe', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(dedupeSummary(ctx.db));
  });

  app.post('/api/trash', asyncRoute(async (req, res) => {
    const trashed = await trashFiles(ctx, req.body?.ids || []);
    res.json({ trashed });
  }));

  app.post('/api/transfer', asyncRoute(async (req, res) => {
    const results = await transferFiles(ctx, {
      ids: req.body?.ids || [],
      targetDriveId: req.body?.targetDriveId,
    });
    res.json({ results });
  }));

  app.post('/api/dedupe/keep', asyncRoute(async (req, res) => {
    res.json(await keepGroup(ctx, { md5: req.body?.md5, keepId: req.body?.keepId || null }));
  }));

  app.post('/api/dedupe/keep-all', asyncRoute(async (req, res) => {
    res.json({ results: await keepAllBest(ctx) });
  }));

  app.patch('/api/drives/:id', (req, res) => {
    res.json({
      drive: updateDrive(ctx.db, req.params.id, {
        status: req.body?.status,
        expiresAt: req.body?.expiresAt,
        label: req.body?.label,
      }),
    });
  });

  app.post('/api/drives/:id/evacuate', (req, res) => {
    res.json({ drive: evacuateDrive(ctx.db, req.params.id) });
  });

  app.post('/api/drives/:id/sync', asyncRoute(async (req, res) => {
    const drive = mustDrive(ctx.db, req.params.id);
    if (drive.provider === 'demo' && !isDemoEnabled(ctx.db)) {
      throw httpError(404, 'not_found', 'That drive is hidden while demo mode is off.');
    }
    const result = await syncDrive(ctx, drive);
    res.json(result);
  }));

  app.post('/api/drives/:id/disconnect', (req, res) => {
    res.json(disconnectDrive(ctx.db, req.params.id));
  });

  app.post('/api/demo', (req, res) => {
    const enabled = setDemoEnabled(ctx.db, Boolean(req.body?.enabled));
    res.json({
      ...bootstrap(ctx.db),
      demoEnabled: enabled,
      oauth: oauthPublic(ctx.db, ctx.config, redirectUri(ctx, req)),
    });
  });

  app.post('/api/oauth/google', (req, res) => {
    res.json(saveGoogleApp(ctx.db, req.body?.clientId, req.body?.clientSecret));
  });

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

  app.get('/api/media/:id/thumb', asyncRoute(async (req, res) => {
    const { file, drive, adapter } = resolveMedia(ctx, req.params.id);
    const result = await adapter.getThumbnail(toAccount(drive), {
      fileId: file.file_id,
      name: file.name,
      mimeType: file.mime_type,
      thumbnailLink: file.thumbnail_link,
    });
    sendStream(res, result);
  }));

  app.get('/api/media/:id/stream', asyncRoute(async (req, res) => {
    const { file, drive, adapter } = resolveMedia(ctx, req.params.id);
    const result = await adapter.openReadStream(toAccount(drive), {
      fileId: file.file_id,
      name: file.name,
      mimeType: file.mime_type,
    }, req.headers.range);
    sendStream(res, result);
  }));

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: { code: 'not_found', message: 'Unknown API route.' } });
  });

  app.use(express.static(ctx.config.publicDir, { index: 'index.html', maxAge: 0, etag: true }));
  app.use((req, res, next) => {
    if (req.method !== 'GET') return next();
    res.sendFile(path.join(ctx.config.publicDir, 'index.html'));
  });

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

function redirectUri(ctx, req) {
  const base = ctx.config.publicBaseUrl || `${req.protocol}://${req.get('host')}`;
  return `${String(base).replace(/\/$/, '')}/api/oauth/google/callback`;
}

function resolveMedia(ctx, id) {
  const file = getFileRow(ctx.db, id);
  if (!file || file.trashed) throw httpError(404, 'not_found', 'File was not found.');
  const drive = mustDrive(ctx.db, file.drive_id);
  if (drive.provider === 'demo' && !isDemoEnabled(ctx.db)) {
    throw httpError(404, 'not_found', 'File was not found.');
  }
  return { file, drive, adapter: ctx.registry.get(drive.provider) };
}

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

function asyncRoute(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}
