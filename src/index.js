/**
* 职责：进程入口（npm start）。创建上下文、启动 HTTP 服务、处理优雅退出。
* Purpose: process entry point (npm start). Builds the context, starts HTTP, handles graceful shutdown.
* 依赖 / Dependencies: context.js, http/app.js.
* 约束：只在这里监听端口；业务逻辑都在 services/ 和 adapters 中。
* Invariants: the only place that binds the port; all logic lives in services/ and adapters.
*/
import { createContext } from './context.js';
import { createApp } from './http/app.js';

const ctx = await createContext();
const server = createApp(ctx).listen(ctx.config.port, ctx.config.host, () => {
  const shown = ctx.config.host === '0.0.0.0' ? 'localhost' : ctx.config.host;
  console.log(`FriendDrive listening on http://${shown}:${ctx.config.port}`);
});

/**
* 收到 SIGTERM/SIGINT 时先停止接收请求，再关闭 SQLite 后退出。
* On SIGTERM/SIGINT: stop accepting requests, then close SQLite and exit.
*/
function shutdown() {
  server.close(() => {
    ctx.db.close();
    process.exit(0);
  });
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
