import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TABLE = new Map();

function load() {
  TABLE.clear();
  // data/tac.csv format: tac,brand,model  (tac = first 8 digits)
  try {
    const raw = fs.readFileSync(path.join(__dirname, '..', 'data', 'tac.csv'), 'utf8');
    for (const line of raw.split('\n')) {
      const [tac, brand, model] = line.trim().split(',');
      if (!tac || tac.startsWith('#')) continue;
      const key = tac.trim().replace(/\D/g, '');
      if (key.length !== 8) continue;
      TABLE.set(key, { brand: brand?.trim() || null, model: model?.trim() || null });
    }
  } catch {
    // a missing table is not fatal; decode just returns nulls
  }
}
load();

/** GSMA Luhn check on a 15-digit IMEI. */
export function luhn(imei) {
  const s = String(imei).replace(/\D/g, '');
  if (s.length !== 15) return false;
  let sum = 0;
  let alt = false;
  for (let i = s.length - 1; i >= 0; i--) {
    let d = Number(s[i]);
    if (alt) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    alt = !alt;
  }
  return sum % 10 === 0;
}

/** Check digit for the first 14 digits. Doubling starts at index 1 from the left. */
export function checkDigit(first14) {
  const s = String(first14).replace(/\D/g, '');
  if (s.length !== 14) return null;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    let d = Number(s[i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return (10 - (sum % 10)) % 10;
}

/**
 * Accept 15 digits as-is when the check digit holds, or complete a 14-digit
 * prefix. Returns null for anything else, so a mistyped IMEI never lands.
 */
export function completeImei(raw) {
  const d = String(raw ?? '').replace(/\D/g, '');
  if (d.length === 15) return luhn(d) ? d : null;
  if (d.length === 14) {
    const full = d + checkDigit(d);
    return luhn(full) ? full : null;
  }
  return null;
}

/** TAC is digits 1-8. The rest is serial plus check digit and carries nothing. */
export function decodeImei(imei) {
  const s = String(imei).replace(/\D/g, '');
  const tac = s.slice(0, 8);
  const hit = TABLE.get(tac) || {};
  return { tac, brand: hit.brand ?? null, model: hit.model ?? null };
}

export function tableSize() {
  return TABLE.size;
}

export function reloadTable() {
  load();
  return TABLE.size;
}