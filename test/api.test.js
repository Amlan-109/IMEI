import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

process.env.NODE_ENV = 'test';
process.env.DB_FILE = path.join(os.tmpdir(), `imei-test-${process.pid}.db`);
process.env.HLR_PROVIDER = 'mock';

const { db, init } = await import('../db.js');
const { createApp } = await import('../app.js');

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

const dash = (opt = {}) => ({ ...opt, headers: { 'x-dash': DASH, 'content-type': 'application/json', ...(opt.headers || {}) } });

async function newDevice(body = { label: 't' }) {
  const r = await fetch(`${base}/api/devices`, dash({ method: 'POST', body: JSON.stringify(body) }));
  assert.equal(r.status, 200);
  return r.json();
}

async function ping(token, body) {
  return fetch(`${base}/api/ingest`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('rejects a missing and a wrong dashboard token', async () => {
  assert.equal((await fetch(`${base}/api/devices`)).status, 401);
  assert.equal((await fetch(`${base}/api/devices?k=nope`)).status, 401);
});

test('accepts the token as a query param and plants a cookie', async () => {
  const r = await fetch(`${base}/api/devices?k=${DASH}`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('set-cookie') || '', /dash=/);
});

test('sets security headers', async () => {
  const r = await fetch(`${base}/api/health`);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('referrer-policy'), 'same-origin');
});

test('rejects a bad IMEI at creation', async () => {
  const r = await fetch(`${base}/api/devices`, dash({ method: 'POST', body: JSON.stringify({ label: 'x', imei: '490154203237519' }) }));
  assert.equal(r.status, 400);
});

test('adopts an IMEI the agent reports', async () => {
  const dev = await newDevice({ label: 'adopt' });
  const r = await ping(dev.token, { lat: 1, lon: 1, acc: 10, imei: '490154203237518' });
  const j = await r.json();
  assert.equal(j.imei.state, 'adopted');

  const row = db.prepare('SELECT imei, brand FROM devices WHERE id = ?').get(dev.id);
  assert.equal(row.imei, '490154203237518');
  assert.equal(row.brand, 'Nokia');
});

test('completes a 14-digit IMEI from the agent', async () => {
  const dev = await newDevice({ label: 'fourteen' });
  const r = await ping(dev.token, { lat: 1, lon: 1, acc: 10, imei: '49015420323751' });
  assert.equal((await r.json()).imei.imei, '490154203237518');
});

test('reports a conflict instead of stealing an IMEI', async () => {
  const dev = await newDevice({ label: 'conflict' });
  const r = await ping(dev.token, { lat: 1, lon: 1, acc: 10, imei: '490154203237518' });
  assert.equal((await r.json()).imei.state, 'conflict');
  assert.equal(db.prepare('SELECT imei FROM devices WHERE id = ?').get(dev.id).imei, null);
});

test('steals on demand', async () => {
  const dev = await newDevice({ label: 'thief' });
  const r = await fetch(`${base}/api/devices/${dev.id}/adopt-imei`, dash({ method: 'POST', body: JSON.stringify({ imei: '490154203237518', steal: true }) }));
  assert.equal(r.status, 200);
  assert.equal(db.prepare('SELECT imei FROM devices WHERE id = ?').get(dev.id).imei, '490154203237518');
});

test('validates coordinates', async () => {
  const dev = await newDevice();
  assert.equal((await ping(dev.token, { lat: 'x', lon: 1 })).status, 400);
  assert.equal((await ping(dev.token, { lat: 91, lon: 0 })).status, 400);
});

test('clamps battery and speed', async () => {
  const dev = await newDevice();
  await ping(dev.token, { lat: 1, lon: 1, acc: 10, batt: 400, speed: 900 });
  const row = db.prepare('SELECT batt, speed FROM pings WHERE device_id = ?').get(dev.id);
  assert.equal(row.batt, null);
  assert.equal(row.speed, null);
});

test('holds a weak fix while a good one is fresh', async () => {
  const dev = await newDevice({ label: 'locate-hold', msisdn: '+15550001234' });
  await ping(dev.token, { lat: 1, lon: 1, acc: 10, src: 'gps' });
  const r = await ping(dev.token, { lat: 2, lon: 2, acc: 900, src: 'net' });
  assert.equal((await r.json()).held !== undefined, true);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM pings WHERE device_id = ?').get(dev.id).n, 1);

  const loc = await fetch(`${base}/api/devices/${dev.id}/locate`, dash({ method: 'POST' }));
  assert.equal(loc.status, 200);
  const locJson = await loc.json();
  assert.equal(locJson.held, true);
  assert.equal(locJson.lat, 1);
  assert.equal(locJson.lon, 1);
  assert.equal(locJson.acc, 10);
});

test('a coarse fix does not flap a fence', async () => {
  const dev = await newDevice();
  await fetch(`${base}/api/devices/${dev.id}/geofence`, dash({ method: 'POST', body: JSON.stringify({ name: 'home', lat: 0, lon: 0, radius_m: 100 }) }));

  await ping(dev.token, { lat: 0, lon: 0, acc: 10, src: 'gps' });
  const after = db.prepare('SELECT inside FROM geofences WHERE device_id = ?').get(dev.id).inside;
  assert.equal(after, 1);

  // coarse fix 200 m out cannot judge a 100 m fence
  await ping(dev.token, { lat: 0, lon: 0.002, acc: 400, src: 'gps' });
  assert.equal(db.prepare('SELECT inside FROM geofences WHERE device_id = ?').get(dev.id).inside, 1);
});

test('geofence exit uses the hysteresis band', async () => {
  const dev = await newDevice();
  await fetch(`${base}/api/devices/${dev.id}/geofence`, dash({ method: 'POST', body: JSON.stringify({ name: 'f', lat: 0, lon: 0, radius_m: 100, hysteresis: 0.5 }) }));
  await ping(dev.token, { lat: 0, lon: 0, acc: 10, src: 'gps' });
  await ping(dev.token, { lat: 0, lon: 0.0012, acc: 10, src: 'gps' }); // 133 m, inside band
  assert.equal(db.prepare('SELECT inside FROM geofences WHERE device_id = ?').get(dev.id).inside, 1);
  await ping(dev.token, { lat: 0, lon: 0.002, acc: 10, src: 'gps' }); // 222 m, out
  assert.equal(db.prepare('SELECT inside FROM geofences WHERE device_id = ?').get(dev.id).inside, 0);
});

test('bad device token is 401', async () => {
  assert.equal((await ping('nope', { lat: 1, lon: 1 })).status, 401);
});

test('unknown api route is json 404', async () => {
  const r = await fetch(`${base}/api/nothing`);
  assert.equal(r.status, 404);
  assert.match(r.headers.get('content-type') || '', /json/);
});

test('csv export has a header row', async () => {
  const dev = await newDevice();
  await ping(dev.token, { lat: 1, lon: 1, acc: 5 });
  const r = await fetch(`${base}/api/devices/${dev.id}/export.csv`, { headers: { 'x-dash': DASH } });
  const text = await r.text();
  assert.match(text.split('\n')[0], /^id,ts_iso,ts,lat,lon,acc_m,speed_mps,batt,src$/);
});