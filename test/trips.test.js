import test from 'node:test';
import assert from 'node:assert/strict';
import { segment, haversine } from '../lib/trips.js';

const at = (ts, lat, lon, extra = {}) => ({ ts, lat, lon, acc: 10, speed: 5, ...extra });

test('haversine matches a known distance', () => {
  const d = haversine(48.8584, 2.2945, 48.8606, 2.3376);
  assert.ok(d > 3000 && d < 3400, `got ${d}`);
});

test('a gap splits trips', () => {
  const p = [at(0, 0, 0), at(1000, 0, 0.001), at(2000000, 0, 0.002), at(2001000, 0, 0.003)];
  assert.equal(segment(p).length, 2);
});

test('a long stop splits trips, a short one does not', () => {
  const short = [
    at(0, 0, 0), at(10000, 0, 0.001),
    at(20000, 0, 0.001, { speed: 0 }), at(40000, 0, 0.001, { speed: 0 }),
    at(50000, 0, 0.002),
  ];
  assert.equal(segment(short).length, 1);

  const long = [
    at(0, 0, 0), at(10000, 0, 0.001),
    at(20000, 0, 0.001, { speed: 0 }),
    at(400000, 0, 0.001, { speed: 0 }),
    at(410000, 0, 0.002),
    at(420000, 0, 0.003),
  ];
  const trips = segment(long);
  assert.equal(trips.length, 2);
  assert.equal(trips[0].stopLike, true);
});

test('coarse fixes are ignored for geometry', () => {
  const p = [at(0, 0, 0), at(10000, 50, 50, { acc: 900 }), at(20000, 0, 0.001)];
  const [t] = segment(p);
  assert.ok(t.distance < 200, `got ${t.distance}`);
});

test('jitter under minMove does not inflate distance', () => {
  const p = [];
  for (let i = 0; i < 50; i++) p.push(at(i * 10000, 0, i % 2 ? 0.00002 : 0));
  const [t] = segment(p);
  assert.ok(t.distance < 120, `got ${t.distance}`);
});

test('single-point trips are dropped', () => {
  assert.equal(segment([at(0, 0, 0)]).length, 0);
});