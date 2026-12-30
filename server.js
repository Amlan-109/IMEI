import 'dotenv/config';
import http from 'node:http';
import { db, init, prune } from './db.js';
import { tableSize } from './lib/tac.js';
import { status as netStatus } from './lib/netlocate.js';
import { createApp, resolveDashToken, startHeartbeat } from './app.js';

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';

init();

const { token: DASH, generated, placeholder } = resolveDashToken();
if (generated) {
  console.log(
    placeholder
      ? '\n  DASH_TOKEN is still the .env.example placeholder; ignoring it for this run:'
      : '\n  DASH_TOKEN not set. Using generated value for this run:'
  );
  console.log('  ' + DASH + '\n');
}

const app = createApp(DASH);
const server = http.createServer(app);

server.on('upgrade', (req, socket, head) => {
  app.locals.upgrade(req, socket, head);
});

const heartbeat = startHeartbeat(app.locals.wss);

const pruner = setInterval(() => {
  const n = prune();
  if (n) console.log(`pruned ${n} pings past retention`);
}, 6 * 3600000).unref();

function shutdown(sig) {
  console.log(`\n${sig}: closing server`);
  clearInterval(heartbeat);
  clearInterval(pruner);
  app.locals.wss.close();
  server.close(() => {
    try {
      db.close();
    } catch {}
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

server.listen(PORT, HOST, () => {
  const s = netStatus();
  console.log(`\n  dashboard:  http://localhost:${PORT}/?k=${DASH}`);
  console.log(`  tac rows:   ${tableSize()}`);
  console.log(`  netlocate:  hlr=${s.hlr}${s.hlrReady ? '' : ' (no key)'} cell=${s.cell}${s.cellReady ? '' : ' (no key)'}`);
  console.log(`  retention:  ${process.env.RETENTION_DAYS || 60} days\n`);
});