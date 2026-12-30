import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { db } from './db.js';
import { decodeImei, completeImei, tableSize } from './lib/tac.js';
import { locateByMsisdn, status as netStatus, isLive } from './lib/netlocate.js';
import { segment, haversine } from './lib/trips.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const WEAK_ACC = Number(process.env.WEAK_ACC_M || 500);
const HOLD_MS = Number(process.env.WEAK_HOLD_MS || 120000);
const LOCATE_PER_HOUR = Number(process.env.LOCATE_BUDGET_PER_HOUR || 60);
const LINK_TTL_MS = Number(process.env.LINK_TTL_HOURS || 168) * 3600000;
const PLACEHOLDER = 'replace_me_with_32_random_hex_chars';

/* ---------- token ---------- */

export function resolveDashToken() {
  const env = process.env.DASH_TOKEN;
  if (env && env !== PLACEHOLDER) return { token: env, generated: false, placeholder: false };
  return { token: crypto.randomBytes(16).toString('hex'), generated: true, placeholder: Boolean(env) };
}

function same(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function secure(req) {
  return req.secure || req.get('x-forwarded-proto') === 'https';
}

/* ---------- rate limits ---------- */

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

let locateWindow = Date.now();
let locateCount = 0;
function budget() {
  if (Date.now() - locateWindow > 3600000) {
    locateCount = 0;
    locateWindow = Date.now();
  }
  return locateCount < LOCATE_PER_HOUR;
}

export function createApp(dashToken) {
  const app = express();
  app.locals.dash = dashToken;
  const wss = new WebSocketServer({ noServer: true });
  app.locals.wss = wss;

  app.set('trust proxy', Number(process.env.TRUST_PROXY || 1));

  app.disable('x-powered-by');

  const ALLOWED = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  app.use((req, res, next) => {
    const o = req.get('origin');
    if (o && ALLOWED.includes(o)) {
      res.set({
        'Access-Control-Allow-Origin': o,
        'Access-Control-Allow-Headers': 'authorization,content-type',
        'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
        Vary: 'Origin',
      });
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'none'; script-src 'self' https://unpkg.com; " +
        "style-src 'self' 'unsafe-inline' https://unpkg.com; " +
        "img-src 'self' data: https://*.basemaps.cartocdn.com https://*.tile.openstreetmap.org; " +
        "font-src 'self' https://unpkg.com; connect-src 'self' ws: wss:; " +
        "base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    });
    next();
  });

  app.use(express.json({ limit: '32kb' }));
  app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html', extensions: ['html'] }));

  const fanout = (deviceId, msg) => {
    const s = JSON.stringify(msg);
    for (const c of wss.clients) {
      if (c.readyState === 1 && c.devId === deviceId) c.send(s);
    }
  };

  const logEvent = (deviceId, kind, body) => {
    db.prepare('INSERT INTO events (device_id, ts, kind, body) VALUES (?,?,?,?)')
      .run(deviceId, Date.now(), kind, body ? JSON.stringify(body) : null);
  };

  function dashOnly(req, res, next) {
    const supplied = req.get('x-dash') || req.query.k || cookies(req).dash || null;
    if (!supplied || !same(supplied, dashToken)) {
      return res.status(401).json({ error: 'bad dashboard token' });
    }
    if (cookies(req).dash !== dashToken) {
      res.cookie('dash', dashToken, {
        httpOnly: true,
        sameSite: 'lax',
        secure: secure(req),
        maxAge: 1000 * 60 * 60 * 24 * 30,
        path: '/',
      });
    }
    next();
  }
  app.locals.dashOnly = dashOnly;

  /* ---------- health ---------- */

  app.get('/api/health', (req, res) => res.json({ ok: true, up: process.uptime() | 0 }));

  app.get('/api/verify', dashOnly, (req, res) => {
    res.json({ ok: true, tacRows: tableSize(), netlocate: netStatus() });
  });

  /* ---------- devices ---------- */

  function adopt(dev, raw) {
    const imei = completeImei(raw);
    if (!imei) return { state: 'invalid' };
    if (dev.imei === imei) return { state: 'same', imei };
    if (dev.imei) return { state: 'mismatch', expected: dev.imei, got: imei };

    const holder = db.prepare('SELECT id, label FROM devices WHERE imei = ? AND id <> ?').get(imei, dev.id);
    if (holder) return { state: 'conflict', imei, heldBy: holder };

    const info = decodeImei(imei);
    db.prepare('UPDATE devices SET imei = ?, tac = ?, brand = ?, model = ? WHERE id = ? AND imei IS NULL')
      .run(imei, info.tac, info.brand, info.model, dev.id);
    logEvent(dev.id, 'imei', { imei });
    return { state: 'adopted', imei, ...info };
  }

  app.post('/api/devices', dashOnly, (req, res) => {
    const { label = 'device', imei = '', msisdn = '' } = req.body || {};
    const clean = String(imei).replace(/\D/g, '');
    const full = clean ? completeImei(clean) : null;
    if (clean && !full) {
      return res.status(400).json({ error: 'IMEI fails the check digit, re-read the digits' });
    }
    const id = crypto.randomUUID();
    const token = crypto.randomBytes(24).toString('base64url');
    const info = full ? decodeImei(full) : { tac: null, brand: null, model: null };
    try {
      db.prepare(
        'INSERT INTO devices (id,label,imei,msisdn,tac,brand,model,token,created_at) VALUES (?,?,?,?,?,?,?,?,?)'
      ).run(id, String(label).slice(0, 60), full, msisdn || null, info.tac, info.brand, info.model, token, Date.now());
    } catch (e) {
      if (String(e).includes('UNIQUE')) return res.status(409).json({ error: 'that IMEI is already tracked' });
      throw e;
    }
    logEvent(id, 'created', { label, imei: full });
    res.json({ id, token, imei: full, ...info });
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

  app.get('/api/devices/:id', dashOnly, (req, res) => {
    const d = db.prepare('SELECT id,label,imei,msisdn,brand,model,created_at FROM devices WHERE id = ?').get(req.params.id);
    if (!d) return res.status(404).json({ error: 'no such device' });
    res.json(d);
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

  /** Manual resolution when an agent reports an IMEI another device already holds. */
  app.post('/api/devices/:id/adopt-imei', dashOnly, (req, res) => {
    const dev = db.prepare('SELECT * FROM devices WHERE id = ?').get(req.params.id);
    if (!dev) return res.status(404).json({ error: 'no such device' });
    const imei = completeImei(req.body?.imei);
    if (!imei) return res.status(400).json({ error: 'IMEI fails the check digit' });

    const holder = db.prepare('SELECT id, label FROM devices WHERE imei = ? AND id <> ?').get(imei, dev.id);
    if (holder) {
      if (!req.body?.steal) return res.status(409).json({ error: `held by ${holder.label}`, heldBy: holder });
      db.prepare('UPDATE devices SET imei = NULL, tac = NULL, brand = NULL, model = NULL WHERE id = ?').run(holder.id);
      logEvent(holder.id, 'imei-released', { imei });
    }
    const info = decodeImei(imei);
    db.prepare('UPDATE devices SET imei = ?, tac = ?, brand = ?, model = ? WHERE id = ?')
      .run(imei, info.tac, info.brand, info.model, dev.id);
    logEvent(dev.id, 'imei', { imei, manual: true });
    res.json({ ok: true, imei, ...info });
  });

  /* ---------- short links ---------- */

  const ALPHA = 'abcdefghjkmnpqrstuvwxyz23456789';

  app.post('/api/devices/:id/link', dashOnly, (req, res) => {
    const dev = db.prepare('SELECT id FROM devices WHERE id = ?').get(req.params.id);
    if (!dev) return res.status(404).json({ error: 'no such device' });
    const code = Array.from(crypto.randomBytes(8), (b) => ALPHA[b % ALPHA.length]).join('');
    db.prepare('INSERT INTO links (code, device_id, created_at, expires_at) VALUES (?,?,?,?)')
      .run(code, dev.id, Date.now(), Date.now() + LINK_TTL_MS);
    res.json({ code, expiresInMs: LINK_TTL_MS });
  });

  app.get('/api/link/:code', (req, res) => {
    if (!limit('l:' + req.ip, 60, 60000)) return res.status(429).json({ error: 'slow down' });
    const row = db
      .prepare('SELECT l.code, l.expires_at, d.token FROM links l JOIN devices d ON d.id = l.device_id WHERE l.code = ?')
      .get(req.params.code);
    if (!row) return res.status(404).json({ error: 'no such link' });
    if (row.expires_at < Date.now()) return res.status(410).json({ error: 'link expired' });
    db.prepare('UPDATE links SET opened_at = COALESCE(opened_at, ?) WHERE code = ?').run(Date.now(), row.code);
    res.set('Cache-Control', 'no-store').json({ token: row.token });
  });

  app.post('/api/link/:code/hide', (req, res) => {
    db.prepare('UPDATE links SET last_hidden_at = ? WHERE code = ?').run(Date.now(), req.params.code);
    res.sendStatus(204);
  });

  app.get('/api/links', dashOnly, (req, res) => {
    res.json(
      db
        .prepare(
          'SELECT l.*, d.label FROM links l JOIN devices d ON d.id = l.device_id ORDER BY l.created_at DESC LIMIT 100'
        )
        .all()
    );
  });

  /* ---------- ingest ---------- */

  function ingestPing(dev, body) {
    const lat = Number(body.lat);
    const lon = Number(body.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw Object.assign(new Error('lat/lon required'), { code: 400 });
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) throw Object.assign(new Error('lat/lon out of range'), { code: 400 });

    const num = (v, min, max) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= min && n <= max ? n : null;
    };

    const acc = num(body.acc, 0, 200000);
    const speed = num(body.speed, 0, 120);
    const batt = (() => {
      const n = num(body.batt, 0, 100);
      return n == null ? null : Math.round(n);
    })();
    const src = ['gps', 'fused', 'wifi', 'cell', 'net'].includes(body.src) ? body.src : 'gps';

    const now = Date.now();
    let ts = Number(body.ts);
    if (!Number.isFinite(ts) || ts > now + 60000 || ts < now - 7 * 86400000) ts = now;

    const weak = src === 'cell' || src === 'net' || (acc != null && acc > WEAK_ACC);
    if (weak) {
      const fresh = db
        .prepare("SELECT 1 FROM pings WHERE device_id = ? AND src IN ('gps','fused') AND ts > ? LIMIT 1")
        .get(dev.id, now - HOLD_MS);
      if (fresh) return { held: true };
    }

    const cell = body.cell ? JSON.stringify(body.cell).slice(0, 500) : null;
    const r = db
      .prepare('INSERT INTO pings (device_id, ts, lat, lon, acc, speed, batt, src, cell) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(dev.id, ts, lat, lon, acc, speed, batt, src, cell);

    const ping = { type: 'ping', id: Number(r.lastInsertRowid), ts, lat, lon, acc, speed, batt, src };
    fanout(dev.id, ping);
    evalFences(dev, lat, lon, acc, ts);
    return { ping, id: ping.id };
  }

  function evalFences(dev, lat, lon, acc, ts) {
    for (const g of db.prepare('SELECT * FROM geofences WHERE device_id = ?').all(dev.id)) {
      // a fix coarser than the fence cannot judge it; skipping stops the flapping
      if (acc != null && acc > g.radius_m) continue;
      const d = haversine(g.lat, g.lon, lat, lon);
      const exitAt = g.radius_m * (1 + (g.hysteresis ?? 0.3));
      const inside = g.inside ? d <= exitAt : d <= g.radius_m;
      if (inside === !!g.inside) continue;
      db.prepare('UPDATE geofences SET inside = ? WHERE id = ?').run(inside ? 1 : 0, g.id);
      fanout(dev.id, { type: 'geofence', name: g.name, inside, lat, lon, ts });
      logEvent(dev.id, inside ? 'enter' : 'exit', { name: g.name, lat, lon, acc });
    }
  }

  app.post('/api/ingest', (req, res, next) => {
    const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const dev = db.prepare('SELECT id, imei FROM devices WHERE token = ?').get(token);
    if (!dev) return res.status(401).json({ error: 'bad device token' });
    if (!limit('i:' + dev.id, 300, 60000)) return res.status(429).json({ error: 'slow down' });

    try {
      const imei = req.body?.imei ? adopt(dev, req.body.imei) : null;
      const out = ingestPing(dev, req.body || {});
      if (out.held) return res.json({ ok: true, held: 'weak fix while a good one is fresh', imei });
      res.json({ ok: true, id: out.id, imei });
    } catch (e) {
      next(e);
    }
  });

  /* ---------- network locate ---------- */

  app.post('/api/devices/:id/locate', dashOnly, async (req, res) => {
    const dev = db.prepare('SELECT * FROM devices WHERE id = ?').get(req.params.id);
    if (!dev) return res.status(404).json({ error: 'no such device' });
    if (!dev.msisdn) return res.status(400).json({ error: 'no MSISDN on file. Network locate needs the number, not the IMEI.' });
    if (!limit('n:' + dev.id, 3, 60000)) return res.status(429).json({ error: 'one every 20s, it costs money' });
    if (isLive() && !budget()) return res.status(429).json({ error: `hourly locate budget spent (${LOCATE_PER_HOUR})` });

    try {
      if (isLive()) locateCount += 1;
      const fix = await locateByMsisdn(dev.msisdn);
      const out = ingestPing(dev, {
        lat: fix.lat,
        lon: fix.lon,
        acc: fix.acc,
        src: 'cell',
        ts: Date.now(),
        cell: fix.cell,
      });
      logEvent(dev.id, 'netfix', { lat: fix.lat, lon: fix.lon, acc: fix.acc, cell: fix.cell });
      if (out.held) {
        const last = db
          .prepare('SELECT id, ts, lat, lon, acc, speed, batt, src FROM pings WHERE device_id = ? ORDER BY ts DESC LIMIT 1')
          .get(dev.id);
        return res.json({ ...last, held: true, cached: fix.cached, ms: fix.ms, provider: fix.cell.provider, cell: fix.cell });
      }
      res.json({ ...out.ping, cached: fix.cached, ms: fix.ms, provider: fix.cell.provider, cell: fix.cell });
    } catch (e) {
      logEvent(dev.id, 'neterr', { error: String(e?.message || e) });
      res.status(502).json({ error: String(e?.message || e) });
    }
  });

  app.get('/api/netlocate', dashOnly, (req, res) => res.json(netStatus()));

  /* ---------- history, trips, export ---------- */

  const window_ = (req) => {
    const until = Number(req.query.until);
    const end = Number.isFinite(until) && until > 0 ? until : Date.now();
    const from = Number(req.query.from) || end - 7 * 86400000;
    return { from, until: end };
  };

  app.get('/api/devices/:id/pings', dashOnly, (req, res) => {
    const since = Number(req.query.since) || 0;
    const until = Number(req.query.until);
    const end = Number.isFinite(until) && until > 0 ? until : Date.now();
    const rows = db
      .prepare(
        'SELECT id, ts, lat, lon, acc, speed, batt, src, cell FROM pings ' +
          'WHERE device_id = ? AND ts >= ? AND ts <= ? ORDER BY ts ASC LIMIT 20000'
      )
      .all(req.params.id, since, end);
    res.json(rows);
  });

  app.get('/api/devices/:id/trips', dashOnly, (req, res) => {
    const { from, until } = window_(req);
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
      stoppedMs: t.stoppedMs,
      stopLike: t.stopLike,
    }));
    res.json({ from, until, pings: rows.length, trips });
  });

  app.get('/api/devices/:id/trip/:n', dashOnly, (req, res) => {
    const { from, until } = window_(req);
    const rows = db
      .prepare('SELECT id, ts, lat, lon, acc, speed, src FROM pings WHERE device_id = ? AND ts BETWEEN ? AND ? ORDER BY ts ASC LIMIT 20000')
      .all(req.params.id, from, until);
    const t = segment(rows)[Number(req.params.n)];
    if (!t) return res.status(404).json({ error: 'no such trip' });
    res.json(t);
  });

  app.get('/api/devices/:id/events', dashOnly, (req, res) => {
    res.json(db.prepare('SELECT * FROM events WHERE device_id = ? ORDER BY ts DESC LIMIT 200').all(req.params.id));
  });

  app.get('/api/devices/:id/export.csv', dashOnly, (req, res) => {
    const rows = db.prepare('SELECT * FROM pings WHERE device_id = ? ORDER BY ts ASC').all(req.params.id);
    const head = 'id,ts_iso,ts,lat,lon,acc_m,speed_mps,batt,src\n';
    const body = rows
      .map((r) => [r.id, new Date(r.ts).toISOString(), r.ts, r.lat, r.lon, r.acc ?? '', r.speed ?? '', r.batt ?? '', r.src].join(','))
      .join('\n');
    res.type('text/csv').attachment(`pings-${req.params.id}.csv`).send(head + body);
  });

  /* ---------- geofences ---------- */

  app.post('/api/devices/:id/geofence', dashOnly, (req, res) => {
    const { name = 'fence', lat, lon, radius_m, hysteresis } = req.body || {};
    if (!Number.isFinite(+lat) || !Number.isFinite(+lon)) return res.status(400).json({ error: 'lat/lon required' });
    const h = Number.isFinite(+hysteresis) ? Math.min(1, Math.max(0, +hysteresis)) : 0.3;
    const r = db
      .prepare('INSERT INTO geofences (device_id, name, lat, lon, radius_m, hysteresis) VALUES (?,?,?,?,?,?)')
      .run(req.params.id, String(name).slice(0, 40), +lat, +lon, Math.max(50, +radius_m || 300), h);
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

  app.locals.upgrade = (req, socket, head) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname !== '/ws') return;
    const supplied = u.searchParams.get('k') || cookies(req).dash;
    if (!supplied || !same(supplied, dashToken)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return socket.destroy();
    }
    const devId = u.searchParams.get('id');
    if (!devId) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.devId = devId;
      wss.emit('connection', ws, req);
    });
  };

  wss.on('connection', (ws) => {
    ws.alive = true;
    ws.on('pong', () => (ws.alive = true));
    ws.send(JSON.stringify({ type: 'hello', devId: ws.devId }));
  });

  /* ---------- errors ---------- */

  app.use('/api', (req, res) => res.status(404).json({ error: 'no such endpoint' }));

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const code = err.code === 400 ? 400 : err.status || 500;
    if (code >= 500) console.error(err);
    res.status(code).json({ error: (err.expose || code < 500) ? String(err.message) : 'internal error' });
  });

  return app;
}

/** keepalive sweep so dead dashboard sockets do not pile up */
export function startHeartbeat(wss) {
  return setInterval(() => {
    for (const c of wss.clients) {
      if (c.alive === false) {
        c.terminate();
        continue;
      }
      c.alive = false;
      c.ping();
    }
  }, 30000).unref();
}