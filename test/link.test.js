import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';

process.env.DB_FILE = path.join(os.tmpdir(), `imei-link-${process.pid}.db`);

const { db, init } = await import('../db.js');
const { createApp } = await import('../app.js');

const DASH = 'link-dash';
init();
const app = createApp(DASH);

const server = await new Promise((r) => {
  const s = app.listen(0, () => r(s));
});
const base = `http://127.0.0.1:${server.address().port}`;

test.after(() => {
  server.close();
  try { db.close(); } catch {}
});

async function device() {
  const r = await fetch(`${base}/api/devices`, {
    method: 'POST',
    headers: { 'x-dash': DASH, 'content-type': 'application/json' },
    body: JSON.stringify({ label: 'l' }),
  });
  return r.json();
}

test('a link resolves to the device token without auth', async () => {
  const d = await device();
  const r = await fetch(`${base}/api/devices/${d.id}/link`, { method: 'POST', headers: { 'x-dash': DASH } });
  const { code } = await r.json();
  const pub = await fetch(`${base}/api/link/${code}`);
  assert.equal(pub.status, 200);
  assert.equal((await pub.json()).token, d.token);
});

test('an expired link is 410', async () => {
  const d = await device();
  const r = await fetch(`${base}/api/devices/${d.id}/link`, { method: 'POST', headers: { 'x-dash': DASH } });
  const { code } = await r.json();
  db.prepare('UPDATE links SET expires_at = ? WHERE code = ?').run(Date.now() - 1000, code);
  assert.equal((await fetch(`${base}/api/link/${code}`)).status, 410);
});

test('an unknown code is 404', async () => {
  assert.equal((await fetch(`${base}/api/link/nope`)).status, 404);
});

test('the allow-list echoes an allowed origin only', async () => {
  process.env.ALLOWED_ORIGINS = 'https://cv66gold.web.app';
  const app2 = createApp(DASH);
  const s2 = await new Promise((r) => { const s = app2.listen(0, () => r(s)); });
  const b2 = `http://127.0.0.1:${s2.address().port}`;
  const good = await fetch(`${b2}/api/health`, { headers: { origin: 'https://cv66gold.web.app' } });
  assert.equal(good.headers.get('access-control-allow-origin'), 'https://cv66gold.web.app');
  const bad = await fetch(`${b2}/api/health`, { headers: { origin: 'https://evil.test' } });
  assert.equal(bad.headers.get('access-control-allow-origin'), null);
  s2.close();
});