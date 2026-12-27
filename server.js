import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { db, init, prune } from './db.js';
import { decodeImei, luhn, tableSize } from './lib/tac.js';
import { locateByMsisdn, status as netStatus } from './lib/netlocate.js';
import { segment, haversine } from './lib/trips.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DASH = process.env.DASH_TOKEN || crypto.randomBytes(16).toString('hex');
const PORT = Number(process.env.PORT || 3000);

init();
if (!process.env.DASH_TOKEN) {
  console.log('\n  DASH_TOKEN not set. Using generated value for this run:');
  console.log('  ' + DASH + '\n');
}

const app = express();
app.use(express.json({ limit: '32kb' }));
app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

/* ---------- helpers ---------- */

const hits = new Map();
function limit(key, max, winMs) {
  const now = Date.now();
  const e = hits.get(key) || { n: 0, t: now };
  if (now - e.t > winMs) {
    e.n = 0;
    e.t = now;
  }
  e.n += 1;
  hits.set(key, e);
  return e.n <= max;
}
setInterval(() => {
  const cut = Date.now() - 600000;
  for (const [k, v] of hits) if (v.t < cut) hits.delete(k);
}, 600000).unref();

function dashOnly(req, res, next) {
  const k = req.get('x-dash') || req.query.k;
  if (k !== DASH) return res.status(401).json({ error: 'bad dashboard token' });
  next();
}

function fanout(deviceId, msg) {
  const s = JSON.stringify(msg);
  for (const c of wss.clients) {
    if (c.readyState === 1 && c.devId === deviceId) c.send(s);
  }
}

function logEvent(deviceId, kind, body) {
  db.prepare('INSERT INTO events (device_id, ts, kind, body) VALUES (?,?,?,?)')
    .run(deviceId, Date.now(), kind, body ? JSON.stringify(body) : null);
}

/* ---------- dashboard auth ---------- */

app.get('/api/verify', dashOnly, (req, res) => {
  res.json({ ok: true, tacRows: tableSize(), netlocate: netStatus() });
});

/* ---------- devices ---------- */

app.post('/api/devices', dashOnly, (req, res) => {
  const { label = 'device', imei = '', msisdn = '' } = req.body || {};
  const clean = String(imei).replace(/\D/g, '');
  if (clean && !luhn(clean)) {
    return res.status(400).json({ error: 'IMEI fails the Luhn check, re-read the digits' });
  }
  const id = crypto.randomUUID();
  const token = crypto.randomBytes(24).toString('base64url');
  const info = clean ? decodeImei(clean) : { tac: null, brand: null, model: null };
  try {
    db.prepare(
      'INSERT INTO devices (id,label,imei,msisdn,tac,brand,model,token,created_at) VALUES (?,?,?,?,?,?,?,?,?)'
    ).run(id, String(label).slice(0, 60), clean || null, msisdn || null, info.tac, info.brand, info.model, token, Date.now());
  } catch (e) {
    if (String(e).includes('UNIQUE')) return res.status(409).json({ error: 'that IMEI is already tracked' });
    throw e;
  }
  logEvent(id, 'created', { label, imei: clean || null });
  res.json({ id, token, imei: clean, ...info });
});

app.get('/api/devices', dashOnly, (req, res) => {
  const rows = db
    .prepare(
      `SELECT d.id, d.label, d.imei, d.msisdn, d.brand, d.model, d.created_at,
              (SELECT json_object('lat', p.lat, 'lon', p.lon, 'acc', p.acc, 'ts', p.ts,
                                  'batt', p.batt, 'src', p.src)
                 FROM pings p WHERE p.device_id = d.id ORDER BY p.ts DESC LIMIT 1) AS last
         FROM devices d ORDER BY d.created_at DESC`
    )
    .all();
  res.json(rows.map((r) => ({ ...r, last: r.last ? JSON.parse(r.last) : null })));
});

app.patch('/api/devices/:id', dashOnly, (req, res) => {
  const { msisdn, label } = req.body || {};
  if (msisdn !== undefined) db.prepare('UPDATE devices SET msisdn = ? WHERE id = ?').run(msisdn || null, req.params.id);
  if (label !== undefined) db.prepare('UPDATE devices SET label = ? WHERE id = ?').run(String(label).slice(0, 60), req.params.id);
  res.json({ ok: true });
});

app.delete('/api/devices/:id', dashOnly, (req, res) => {
  db.prepare('DELETE FROM devices WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

/* ---------- network locate ---------- */

app.post('/api/devices/:id/locate', dashOnly, async (req, res) => {
  const dev = db.prepare('SELECT * FROM devices WHERE id = ?').get(req.params.id);
  if (!dev) return res.status(404).json({ error: 'no such device' });
  if (!dev.msisdn) return res.status(400).json({ error: 'no MSISDN on file. Network locate needs the number, not the IMEI.' });
  if (!limit('n:' + dev.id, 3, 60000)) return res.status(429).json({ error: 'one every 20s, it costs money' });

  try {
    const fix = await locateByMsisdn(dev.msisdn);
    const r = db
      .prepare('INSERT INTO pings (device_id, ts, lat, lon, acc, speed, batt, src, cell) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(dev.id, Date.now(), fix.lat, fix.lon, fix.acc, null, null, 'cell', JSON.stringify(fix.cell));
    const payload = {
      type: 'ping',
      id: Number(r.lastInsertRowid),
      ts: Date.now(),
      lat: fix.lat,
      lon: fix.lon,
      acc: fix.acc,
      speed: null,
      batt: null,
      src: 'cell',
    };
    fanout(dev.id, payload);
    logEvent(dev.id, 'netfix', { lat: fix.lat, lon: fix.lon, acc: fix.acc, cell: fix.cell });
    res.json({ ...payload, cached: fix.cached, ms: fix.ms, provider: fix.cell.provider, cell: fix.cell });
  } catch (e) {
    logEvent(dev.id, 'neterr', { error: String(e.message) });
    res.status(502).json({ error: String(e.message) });
  }
});

app.get('/api/netlocate', dashOnly, (req, res) => res.json(netStatus()));

/* ---------- ingest ---------- */

app.post('/api/ingest', (req, res) => {
  const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const dev = db.prepare('SELECT id FROM devices WHERE token = ?').get(token);
  if (!dev) return res.status(401).json({ error: 'bad device token' });
  if (!limit('i:' + dev.id, 300, 60000)) return res.status(429).json({ error: 'slow down' });

  const b = req.body || {};
  const lat = Number(b.lat);
  const lon = Number(b.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return res.status(400).json({ error: 'lat/lon required' });
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return res.status(400).json({ error: 'lat/lon out of range' });

  const acc = Number.isFinite(Number(b.acc)) ? Number(b.acc) : null;
  const speed = Number.isFinite(Number(b.speed)) ? Number(b.speed) : null;
  const batt = Number.isFinite(Number(b.batt)) ? Math.round(Number(b.batt)) : null;
  const src = ['gps', 'fused', 'cell', 'wifi', 'net'].includes(b.src) ? b.src : 'gps';
  const ts = Number.isFinite(Number(b.ts)) && Math.abs(Date.now() - Number(b.ts)) < 86400000 ? Number(b.ts) : Date.now();
  const cell = b.cell ? JSON.stringify(b.cell).slice(0, 500) : null;

  if (src === 'net') {
    const recent = db
      .prepare("SELECT 1 FROM pings WHERE device_id = ? AND src IN ('gps','fused') AND ts > ? LIMIT 1")
      .get(dev.id, Date.now() - 120000);
    if (recent) return res.json({ ok: true, held: 'weak fix while a good one is fresh' });
  }

  const r = db
    .prepare('INSERT INTO pings (device_id, ts, lat, lon, acc, speed, batt, src, cell) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(dev.id, ts, lat, lon, acc, speed, batt, src, cell);

  fanout(dev.id, { type: 'ping', id: Number(r.lastInsertRowid), ts, lat, lon, acc, speed, batt, src });

  for (const g of db.prepare('SELECT * FROM geofences WHERE device_id = ?').all(dev.id)) {
    const inside = haversine(g.lat, g.lon, lat, lon) <= g.radius_m;
    if (inside !== !!g.inside) {
      db.prepare('UPDATE geofences SET inside = ? WHERE id = ?').run(inside ? 1 : 0, g.id);
      fanout(dev.id, { type: 'geofence', name: g.name, inside, lat, lon, ts });
      logEvent(dev.id, inside ? 'enter' : 'exit', { name: g.name, lat, lon });
    }
  }
  res.json({ ok: true, id: Number(r.lastInsertRowid) });
});

/* ---------- history, trips, export ---------- */

app.get('/api/devices/:id/pings', dashOnly, (req, res) => {
  const since = Number(req.query.since) || 0;
  const until = Number(req.query.until) || Date.now();
  const rows = db
    .prepare(
      'SELECT id, ts, lat, lon, acc, speed, batt, src, cell FROM pings ' +
        'WHERE device_id = ? AND ts >= ? AND ts <= ? ORDER BY ts ASC LIMIT 20000'
    )
    .all(req.params.id, since, until);
  res.json(rows);
});

app.get('/api/devices/:id/trips', dashOnly, (req, res) => {
  const until = Number(req.query.until) || Date.now();
  const from = Number(req.query.from) || until - 7 * 86400000;
  const rows = db
    .prepare('SELECT id, ts, lat, lon, acc, speed, src FROM pings WHERE device_id = ? AND ts BETWEEN ? AND ? ORDER BY ts ASC LIMIT 20000')
    .all(req.params.id, from, until);

  const trips = segment(rows).map((t, i) => ({
    n: i,
    start: t.start,
    end: t.end,
    points: t.points.length,
    distance: Math.round(t.distance),
    maxSpeed: t.maxSpeed,
    avgSpeed: t.avgSpeed,
    stopLike: t.stopLike,
  }));
  res.json({ from, until, pings: rows.length, trips });
});

app.get('/api/devices/:id/trip/:n', dashOnly, (req, res) => {
  const until = Number(req.query.until) || Date.now();
  const from = Number(req.query.from) || until - 7 * 86400000;
  const rows = db
    .prepare('SELECT id, ts, lat, lon, acc, speed, src FROM pings WHERE device_id = ? AND ts BETWEEN ? AND ? ORDER BY ts ASC LIMIT 20000')
    .all(req.params.id, from, until);
  const trips = segment(rows);
  const t = trips[Number(req.params.n)];
  if (!t) return res.status(404).json({ error: 'no such trip' });
  res.json(t);
});

app.get('/api/devices/:id/events', dashOnly, (req, res) => {
  res.json(db.prepare('SELECT * FROM events WHERE device_id = ? ORDER BY ts DESC LIMIT 200').all(req.params.id));
});

app.get('/api/devices/:id/export.csv', dashOnly, (req, res) => {
  const rows = db.prepare('SELECT * FROM pings WHERE device_id = ? ORDER BY ts ASC').all(req.params.id);
  const head = 'id,ts_iso,lat,lon,acc_m,speed_mps,batt,src\n';
  const body = rows
    .map((r) => [r.id, new Date(r.ts).toISOString(), r.lat, r.lon, r.acc ?? '', r.speed ?? '', r.batt ?? '', r.src].join(','))
    .join('\n');
  res.type('text/csv').attachment(`pings-${req.params.id}.csv`).send(head + body);
});

/* ---------- geofences ---------- */

app.post('/api/devices/:id/geofence', dashOnly, (req, res) => {
  const { name = 'fence', lat, lon, radius_m } = req.body || {};
  if (!Number.isFinite(+lat) || !Number.isFinite(+lon)) return res.status(400).json({ error: 'lat/lon required' });
  const r = db
    .prepare('INSERT INTO geofences (device_id, name, lat, lon, radius_m) VALUES (?,?,?,?,?)')
    .run(req.params.id, String(name).slice(0, 40), +lat, +lon, Math.max(50, +radius_m || 300));
  res.json({ id: Number(r.lastInsertRowid) });
});

app.get('/api/devices/:id/geofence', dashOnly, (req, res) => {
  res.json(db.prepare('SELECT * FROM geofences WHERE device_id = ?').all(req.params.id));
});

app.delete('/api/geofence/:id', dashOnly, (req, res) => {
  db.prepare('DELETE FROM geofences WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

/* ---------- websocket ---------- */

wss.on('connection', (ws, req) => {
  const u = new URL(req.url, 'http://x');
  if (u.searchParams.get('k') !== DASH) return ws.close(1008, 'bad token');
  ws.devId = u.searchParams.get('id');
  if (!ws.devId) return ws.close(1008, 'no device');
  ws.send(JSON.stringify({ type: 'hello', devId: ws.devId }));
});

/* ---------- boot ---------- */

setInterval(() => {
  const n = prune();
  if (n) console.log(`pruned ${n} pings past retention`);
}, 6 * 3600000).unref();

server.listen(PORT, () => {
  const s = netStatus();
  console.log(`\n  dashboard:  http://localhost:${PORT}/?k=${DASH}`);
  console.log(`  tac rows:   ${tableSize()}`);
  console.log(`  netlocate:  hlr=${s.hlr}${s.hlrReady ? '' : ' (no key)'} cell=${s.cell}${s.cellReady ? '' : ' (no key)'}`);
  console.log(`  retention:  ${process.env.RETENTION_DAYS || 60} days\n`);
});