/**
* 职责：测试公共工具：临时数据目录、创建上下文、启动随机端口的 HTTP 服务、简化的 API 请求。
* Purpose: shared test helpers: temp data dir, context creation, HTTP server on a random port, small API client.
* 依赖 / Dependencies: src/context.js, src/http/app.js.
* 约束：每个测试用独立临时目录，互不污染；测试结束后调用 close() 释放端口和数据库。
* Invariants: each test gets its own temp dir; call close() afterwards to free the port and database.
*/
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext } from '../src/context.js';
import { createApp } from '../src/http/app.js';

const here = path.dirname(fileURLToPath(import.meta.url));
/** 仓库根目录 / Repository root. */
export const rootDir = path.resolve(here, '..');

/** 新建系统临时目录 / Create a temp directory. */
export function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'frienddrive-'));
}

/** 在临时目录创建上下文（含演示数据）。/ Create a context in a temp dir (with demo data). 可传 fetchImpl 注入 mock / pass fetchImpl to inject a mock. */
export async function makeContext(overrides = {}) {
  const dataDir = overrides.dataDir || tempDir();
  return createContext({ ...overrides, dataDir });
}

/** 在 127.0.0.1 随机端口启动 / Listen on a random 127.0.0.1 port. */
export function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

/** 启动完整应用，返回 {ctx, base, close}。/ Start the full app, returns {ctx, base, close}. */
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

/** 请求 API，自动解析 JSON（非 JSON 则返回文本）。/ Call the API and parse JSON (raw text if not JSON). */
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
