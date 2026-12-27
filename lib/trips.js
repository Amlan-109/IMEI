/**
 * Split a ping series into trips and stops.
 *
 * A trip is a run of pings with no gap longer than gapMs. Anything slower than
 * stopSpeed for longer than stopMs becomes a stop inside the trip rather than a
 * new trip, so a traffic light does not shatter the history.
 */

export function segment(pings, { gapMs = 10 * 60 * 1000, stopSpeed = 1.4, stopMs = 3 * 60 * 1000 } = {}) {
  const trips = [];
  let cur = null;
  let lastTs = 0;

  for (const p of pings) {
    if (!cur || p.ts - lastTs > gapMs) {
      cur = { start: p.ts, end: p.ts, points: [], distance: 0, maxSpeed: 0, stops: 0 };
      trips.push(cur);
    }
    cur.points.push(p);
    cur.end = p.ts;
    if (cur.points.length > 1) {
      const prev = cur.points[cur.points.length - 2];
      cur.distance += haversine(prev.lat, prev.lon, p.lat, p.lon);
    }
    if (p.speed != null) cur.maxSpeed = Math.max(cur.maxSpeed, p.speed);
    if (p.speed != null && p.speed < stopSpeed) cur.stops += 1;
    lastTs = p.ts;
  }

  for (const t of trips) {
    t.moving = t.end - t.start;
    t.avgSpeed = t.moving > 0 ? t.distance / (t.moving / 1000) : 0;
    t.stopLike = t.stops * 10 * 1000 >= stopMs;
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
