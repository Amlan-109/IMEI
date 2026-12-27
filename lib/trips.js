/**
 * Split a ping series into trips and stops.
 *
 * A trip is a run of pings with no gap longer than gapMs. Fixes coarser than
 * accMax are ignored for geometry, and short hops under minMove do not count
 * toward distance, so jitter does not inflate it. A run of slow fixes longer
 * than stopMs closes the trip and starts a new one, so a red light stays a
 * pause while a lunch stop becomes its own trip.
 */

export function segment(pings, {
  gapMs = 10 * 60 * 1000,
  stopSpeed = 1.4,
  stopMs = 3 * 60 * 1000,
  accMax = 120,
  minMove = 8,
} = {}) {
  const trips = [];
  let cur = null;
  let last = null;

  const open = (ts) => {
    cur = { start: ts, end: ts, points: [], distance: 0, maxSpeed: 0, stoppedMs: 0 };
    trips.push(cur);
  };

  for (const p of pings) {
    if (p.acc != null && p.acc > accMax) continue;

    const moved = last ? haversine(last.lat, last.lon, p.lat, p.lon) : 0;
    const slow = p.speed != null && p.speed < stopSpeed;

    if (!cur) open(p.ts);
    else if (p.ts - last.ts > gapMs) open(p.ts);
    else if (!slow && cur.stoppedMs >= stopMs) open(p.ts);

    cur.points.push(p);
    cur.end = p.ts;

    if (last) {
      if (p.speed != null && last.speed != null && slow && last.speed < stopSpeed) {
        cur.stoppedMs += p.ts - last.ts;
      }
      if (!slow || moved >= minMove) cur.distance += moved;
    }

    if (p.speed != null) cur.maxSpeed = Math.max(cur.maxSpeed, p.speed);
    last = p;
  }

  for (const t of trips) {
    t.movingMs = Math.max(0, t.end - t.start);
    t.avgSpeed = t.movingMs > 0 ? t.distance / (t.movingMs / 1000) : 0;
    t.stopLike = t.stoppedMs >= stopMs;
  }

  return trips.filter((t) => t.points.length > 1);
}

export function haversine(a, b, c, d) {
  const R = 6371000;
  const r = Math.PI / 180;
  const dLat = (c - a) * r;
  const dLon = (d - b) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}