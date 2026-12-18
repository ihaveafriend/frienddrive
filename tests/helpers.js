import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext } from '../src/context.js';
import { createApp } from '../src/http/app.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const rootDir = path.resolve(here, '..');

export function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'frienddrive-'));
}

export async function makeContext(overrides = {}) {
  const dataDir = overrides.dataDir || tempDir();
  return createContext({ ...overrides, dataDir });
}

export function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

export async function startApp(overrides = {}) {
  const ctx = await makeContext(overrides);
  const server = await listen(createApp(ctx));
  const { port } = server.address();
  return {
    ctx,
    base: `http://127.0.0.1:${port}`,
    async close() {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      ctx.db.close();
    },
  };
}

export async function api(base, pathname, options = {}) {
  const response = await fetch(`${base}${pathname}`, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { response, data };
}
