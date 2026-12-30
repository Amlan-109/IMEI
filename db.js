import { DatabaseSync } from 'node:sqlite';

export const db = new DatabaseSync(process.env.DB_FILE || 'tracker.db');
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA busy_timeout = 5000');

export function init() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, label TEXT NOT NULL DEFAULT 'device', imei TEXT UNIQUE, msisdn TEXT, tac TEXT, brand TEXT, model TEXT, token TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS pings (id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE, ts INTEGER NOT NULL, lat REAL NOT NULL, lon REAL NOT NULL, acc REAL, speed REAL, batt INTEGER, src TEXT NOT NULL DEFAULT 'gps', cell TEXT);
    CREATE INDEX IF NOT EXISTS pings_device_ts ON pings (device_id, ts DESC);
    CREATE INDEX IF NOT EXISTS pings_ts ON pings (ts);
    CREATE TABLE IF NOT EXISTS geofences (id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE, name TEXT NOT NULL, lat REAL NOT NULL, lon REAL NOT NULL, radius_m REAL NOT NULL, hysteresis REAL NOT NULL DEFAULT 0.3, inside INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE, ts INTEGER NOT NULL, kind TEXT NOT NULL, body TEXT);
    CREATE TABLE IF NOT EXISTS cell_cache (key TEXT PRIMARY KEY, lat REAL NOT NULL, lon REAL NOT NULL, acc REAL, ts INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS links (code TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, opened_at INTEGER, last_hidden_at INTEGER);
    CREATE INDEX IF NOT EXISTS links_device ON links (device_id);
  `);

  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);

  const dev = cols('devices');
  if (!dev.includes('msisdn')) db.exec('ALTER TABLE devices ADD COLUMN msisdn TEXT');

  const ping = cols('pings');
  if (!ping.includes('cell')) db.exec('ALTER TABLE pings ADD COLUMN cell TEXT');

  const fence = cols('geofences');
  if (!fence.includes('hysteresis')) {
    db.exec('ALTER TABLE geofences ADD COLUMN hysteresis REAL NOT NULL DEFAULT 0.3');
  }
}

export function prune() {
  const days = Number(process.env.RETENTION_DAYS || 60);
  const cut = Date.now() - days * 86400000;
  const n = db.prepare('DELETE FROM pings WHERE ts < ?').run(cut).changes;
  db.prepare('DELETE FROM events WHERE ts < ?').run(cut);
  db.prepare('DELETE FROM cell_cache WHERE ts < ?').run(Date.now() - 30 * 86400000);
  db.prepare('DELETE FROM links WHERE expires_at < ?').run(Date.now() - 30 * 86400000);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  return n;
}