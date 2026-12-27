import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TABLE = new Map();

// data/tac.csv format: tac,brand,model  (tac = first 8 digits)
try {
  const raw = fs.readFileSync(path.join(__dirname, '..', 'data', 'tac.csv'), 'utf8');
  for (const line of raw.split('\n')) {
    const [tac, brand, model] = line.trim().split(',');
    if (!tac || tac.startsWith('#')) continue;
    TABLE.set(tac.trim(), { brand: brand?.trim() || null, model: model?.trim() || null });
  }
} catch {
  // a missing table is not fatal; decode just returns nulls
}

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
