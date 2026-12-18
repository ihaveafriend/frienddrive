import { createContext } from './context.js';
import { createApp } from './http/app.js';

const ctx = await createContext();
const server = createApp(ctx).listen(ctx.config.port, ctx.config.host, () => {
  const shown = ctx.config.host === '0.0.0.0' ? 'localhost' : ctx.config.host;
  console.log(`FriendDrive listening on http://${shown}:${ctx.config.port}`);
});

function shutdown() {
  server.close(() => {
    ctx.db.close();
    process.exit(0);
  });
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
