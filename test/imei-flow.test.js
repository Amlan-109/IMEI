import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

process.env.NODE_ENV = 'test';
process.env.DB_FILE = path.join(os.tmpdir(), `imei-flow-test-${process.pid}.db`);
process.env.HLR_PROVIDER = 'mock';

const { db, init } = await import('../db.js');
const { createApp } = await import('../app.js');
const { completeImei } = await import('../lib/tac.js');

const DASH = 'test-dash-token';
init();
const app = createApp(DASH);

const server = await new Promise((resolve) => {
  const s = app.listen(0, () => resolve(s));
});
const base = `http://127.0.0.1:${server.address().port}`;

test.after(() => {
  server.close();
  try { db.close(); } catch {}
  for (const f of [process.env.DB_FILE, `${process.env.DB_FILE}-wal`, `${process.env.DB_FILE}-shm`]) {
    try { fs.unlinkSync(f); } catch {}
  }
});

test('the server ignores an IMEI that fails the check digit', async () => {
  assert.equal(completeImei('490154203237519'), null);

  const devRes = await fetch(`${base}/api/devices`, {
    method: 'POST',
    headers: { 'x-dash': DASH, 'content-type': 'application/json' },
    body: JSON.stringify({ label: 'bad-imei' }),
  });
  assert.equal(devRes.status, 200);
  const dev = await devRes.json();

  const pingRes = await fetch(`${base}/api/ingest`, {
    method: 'POST',
    headers: { authorization: `Bearer ${dev.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ lat: 1, lon: 1, acc: 10, imei: '490154203237519' }),
  });
  assert.equal(pingRes.status, 200);
  const body = await pingRes.json();
  assert.equal(body.imei.state, 'invalid');
  assert.equal(db.prepare('SELECT imei FROM devices WHERE id = ?').get(dev.id).imei, null);
});
