/* Replay a walk through the API so you can test without a phone.
 * usage: node scripts/simulate.js <deviceId> <token> [lat] [lon] [steps]
 */

const [, , id, token, lat = '48.8584', lon = '2.2945', steps = '40'] = process.argv;
if (!id || !token) {
  console.log('usage: node scripts/simulate.js <deviceId> <token> [lat] [lon] [steps]');
  process.exit(1);
}

const base = process.env.BASE || 'http://localhost:3000';
let la = Number(lat);
let lo = Number(lon);
let n = 0;

async function tick() {
  la += (Math.random() - 0.45) * 0.00035;
  lo += (Math.random() - 0.5) * 0.0005;
  const body = {
    lat: la,
    lon: lo,
    acc: 8 + Math.random() * 25,
    speed: 1.2 + Math.random() * 8,
    batt: Math.max(5, 100 - n),
    src: 'gps',
    ts: Date.now(),
  };
  const r = await fetch(base + '/api/ingest', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  console.log(n, r.status, la.toFixed(5), lo.toFixed(5));
  if (++n < Number(steps)) setTimeout(tick, 3000);
}

tick();
