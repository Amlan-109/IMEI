/**
 * Network-side positioning: MSISDN to serving cell to coordinate.
 *
 * Nothing here can start from an IMEI alone. The carrier knows the IMEI of a
 * device, but the APIs are keyed on the number, so you need the MSISDN stored
 * alongside. Keep both when you enrol a device.
 *
 * Providers:
 *   HLR_PROVIDER = mock | hlr-lookups
 *   CELL_PROVIDER = opencellid | unwired
 *
 * mock derives a stable fake cell from the digits, so the whole pipeline is
 * testable with no key and no money.
 */

import crypto from 'node:crypto';
import { db } from '../db.js';

const HLR = process.env.HLR_PROVIDER || 'mock';
const HLR_KEY = process.env.HLR_KEY || '';
const CELL = process.env.CELL_PROVIDER || 'opencellid';
const CELL_KEY = process.env.CELL_KEY || '';
const TTL = Number(process.env.CELL_CACHE_TTL || 86400) * 1000;
const TIMEOUT_MS = Number(process.env.PROVIDER_TIMEOUT_MS || 8000);

/* rough centroids so mock fixes land in the right country instead of Paris */
const CENTROID = {
  310: [39.8, -98.6], 234: [54.0, -2.0], 262: [51.2, 10.4], 208: [46.6, 2.4],
  404: [22.0, 79.0], 440: [36.2, 138.2], 505: [-25.3, 133.8], 724: [-10.8, -52.9],
  250: [61.5, 95.0], 460: [35.9, 104.2], 470: [23.7, 90.4],
};

export function status() {
  return {
    hlr: HLR,
    hlrReady: HLR === 'mock' || Boolean(HLR_KEY),
    cell: CELL,
    cellReady: Boolean(CELL_KEY),
    live: HLR !== 'mock' && Boolean(HLR_KEY) && Boolean(CELL_KEY),
    cacheRows: db.prepare('SELECT COUNT(*) n FROM cell_cache').get().n,
  };
}

function normalise(msisdn) {
  const raw = String(msisdn || '').replace(/[^\d+]/g, '');
  if (!raw) return null;
  const plus = raw.startsWith('+') ? raw : '+' + raw.replace(/^00/, '');
  return /^\+\d{8,15}$/.test(plus) ? plus : null;
}

async function fetchJson(url, init) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
      const j = await r.json().catch(() => ({}));
      if (r.status >= 500 && attempt === 0) {
        lastErr = new Error(`provider returned ${r.status}`);
        continue;
      }
      return { ok: r.ok, status: r.status, body: j };
    } catch (e) {
      lastErr = e;
      if (e.name === 'TimeoutError' || e.name === 'AbortError') {
        lastErr = new Error(`provider timed out after ${TIMEOUT_MS}ms`);
      }
    }
  }
  throw lastErr;
}

/* ---------- step 1: number to serving cell ---------- */

async function hlrLookup(msisdn) {
  const num = normalise(msisdn);
  if (!num) throw new Error('MSISDN must be E.164, for example +15551234567');

  if (HLR === 'mock') {
    const h = crypto.createHash('sha256').update(num).digest();
    const mcc = process.env.MOCK_MCC || (num.startsWith('+880') ? '470' : '310');
    return {
      mcc,
      mnc: String(260 + (h[0] % 40)),
      lac: 1000 + (h.readUInt16BE(1) % 60000),
      cid: 100000 + (h.readUInt32BE(3) % 900000),
      radio: 'lte',
      provider: 'mock',
      mocked: true,
    };
  }

  if (HLR !== 'hlr-lookups') throw new Error(`unknown HLR_PROVIDER ${HLR}`);
  if (!HLR_KEY) throw new Error('HLR_KEY missing');

  const { ok, body: j } = await fetchJson('https://api.hlr-lookups.com/v1/hlr-lookup', {
    method: 'POST',
    headers: { authorization: `Bearer ${HLR_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ msisdn: num }),
  });
  if (!ok) throw new Error(j.message || j.error || 'HLR provider rejected the number');
  if (j.mcc == null || j.lac == null || j.cell_id == null) {
    throw new Error('device not attached, or number not in an HLR');
  }

  return {
    mcc: String(j.mcc),
    mnc: String(j.mnc ?? ''),
    lac: Number(j.lac),
    cid: Number(j.cell_id),
    radio: j.radio || 'lte',
    provider: 'hlr-lookups',
    imsi: j.imsi || null,
    msc: j.msc || null,
  };
}

/* ---------- step 2: cell to coordinate ---------- */

async function cgiToLatLon(cell) {
  const key = `${cell.mcc}:${cell.mnc}:${cell.lac}:${cell.cid}`;

  const hit = db.prepare('SELECT * FROM cell_cache WHERE key = ?').get(key);
  if (hit && Date.now() - hit.ts < TTL) {
    return { lat: hit.lat, lon: hit.lon, acc: hit.acc, cached: true };
  }

  if (HLR === 'mock') {
    const [baseLat, baseLon] = CENTROID[cell.mcc] || [20, 0];
    const h = crypto.createHash('md5').update(key).digest();
    const lat = baseLat + (h.readUInt16BE(0) % 40000) / 10000 - 2;
    const lon = baseLon + (h.readUInt16BE(2) % 40000) / 10000 - 2;
    return store(key, lat, lon, 450);
  }

  if (!CELL_KEY) throw new Error('CELL_KEY missing');

  let out;
  if (CELL === 'opencellid') {
    const u = new URL('https://opencellid.org/cell/get');
    u.search = new URLSearchParams({
      key: CELL_KEY,
      mcc: cell.mcc,
      mnc: cell.mnc,
      lac: cell.lac,
      cellid: cell.cid,
      format: 'json',
    });
    const { ok, body: j } = await fetchJson(u);
    if (!ok || j.error) throw new Error(j.error || 'cell provider rejected the query');
    if (j.lat == null || j.lon == null) throw new Error('cell not in the database');
    out = { lat: Number(j.lat), lon: Number(j.lon), acc: Number(j.range) || 1000 };
  } else if (CELL === 'unwired') {
    const { body: j } = await fetchJson('https://us1.unwiredlabs.com/v2/process.php', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: CELL_KEY,
        radio: cell.radio,
        mcc: cell.mcc,
        mnc: cell.mnc,
        lac: cell.lac,
        cid: cell.cid,
      }),
    });
    if (j.status !== 'ok') throw new Error(j.message || 'cell provider rejected the query');
    out = { lat: Number(j.lat), lon: Number(j.lon), acc: Number(j.accuracy) || 1000 };
  } else {
    throw new Error(`unknown CELL_PROVIDER ${CELL}`);
  }

  if (!Number.isFinite(out.lat) || !Number.isFinite(out.lon)) {
    throw new Error('cell provider returned no usable coordinate');
  }
  return store(key, out.lat, out.lon, out.acc);
}

function store(key, lat, lon, acc) {
  db.prepare(
    'INSERT INTO cell_cache (key, lat, lon, acc, ts) VALUES (?,?,?,?,?) ' +
      'ON CONFLICT(key) DO UPDATE SET lat=excluded.lat, lon=excluded.lon, acc=excluded.acc, ts=excluded.ts'
  ).run(key, lat, lon, acc, Date.now());
  return { lat, lon, acc, cached: false };
}

/* ---------- orchestration ---------- */

export async function locateByMsisdn(msisdn) {
  const started = Date.now();
  const cell = await hlrLookup(msisdn);
  const pos = await cgiToLatLon(cell);
  return {
    lat: pos.lat,
    lon: pos.lon,
    acc: pos.acc,
    cell,
    cached: Boolean(pos.cached),
    ms: Date.now() - started,
  };
}

export function isLive() {
  return HLR !== 'mock';
}