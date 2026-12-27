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

/* ---------- step 1: number to serving cell ---------- */

async function hlrLookup(msisdn) {
  const num = normalise(msisdn);
  if (!num) throw new Error('MSISDN must be E.164, for example +15551234567');

  if (HLR === 'mock') {
    const h = crypto.createHash('sha256').update(num).digest();
    return {
      mcc: '310',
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

  const r = await fetch('https://api.hlr-lookups.com/v1/hlr-lookup', {
    method: 'POST',
    headers: { authorization: `Bearer ${HLR_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ msisdn: num }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message || j.error || `HLR provider returned ${r.status}`);
  if (!j.mcc || !j.lac || !j.cell_id) throw new Error('device not attached, or number not in an HLR');

  return {
    mcc: String(j.mcc),
    mnc: String(j.mnc),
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
    const h = crypto.createHash('md5').update(key).digest();
    const lat = 48.85 + (h.readUInt16BE(0) % 4000) / 100000;
    const lon = 2.33 + (h.readUInt16BE(2) % 4000) / 100000;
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
    const r = await fetch(u);
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error(j.error || `cell provider returned ${r.status}`);
    if (!j.lat || !j.lon) throw new Error('cell not in the database');
    out = { lat: Number(j.lat), lon: Number(j.lon), acc: Number(j.range) || 1000 };
  } else if (CELL === 'unwired') {
    const r = await fetch('https://us1.unwiredlabs.com/v2/process.php', {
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
    const j = await r.json().catch(() => ({}));
    if (j.status !== 'ok') throw new Error(j.message || 'cell provider rejected the query');
    out = { lat: Number(j.lat), lon: Number(j.lon), acc: Number(j.accuracy) || 1000 };
  } else {
    throw new Error(`unknown CELL_PROVIDER ${CELL}`);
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
