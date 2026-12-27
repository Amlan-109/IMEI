/* No-install agent. GPS in, pings out, queue on failure. */

const $ = (s) => document.querySelector(s);
const qs = new URLSearchParams(location.search);
const tParam = qs.get('t');
if (tParam) {
  localStorage.setItem('trk.t', tParam);
  history.replaceState({}, '', location.pathname);
}
const token = tParam || localStorage.getItem('trk.t');

const GOOD = 50, OK = 500, HOLD_MS = 120000, MAX_QUEUE = 500;
let watchId = null;
let timer = null;
let wake = null;
let buf = [];
let lastSent = 0;
let lastGood = 0;
let last = null;
let batt = null;
let running = false;

const classify = (a) => (!a ? 'net' : a <= GOOD ? 'gps' : a <= OK ? 'fused' : 'net');

function say(html, cls) {
  $('#state').innerHTML = html;
  $('#state').className = 'state ' + (cls || '');
}

function luhn(n) {
  let sum = 0;
  let alt = false;
  for (let i = n.length - 1; i >= 0; i--) {
    let d = Number(n[i]);
    if (alt) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    alt = !alt;
  }
  return n.length === 15 && sum % 10 === 0;
}

function checkDigit(first14) {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    let d = Number(first14[i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return (10 - (sum % 10)) % 10;
}

function completeImei(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length === 15) return luhn(d) ? d : null;
  if (d.length === 14) {
    const full = d + checkDigit(d);
    return luhn(full) ? full : null;
  }
  return null;
}

function dist(a, b, c, d) {
  const R = 6371000;
  const r = Math.PI / 180;
  const dLat = (c - a) * r;
  const dLon = (d - b) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function smooth() {
  if (buf.length === 1) return buf[0];
  const la = buf.map((x) => x.lat).sort((a, b) => a - b);
  const lo = buf.map((x) => x.lon).sort((a, b) => a - b);
  const spread = dist(la[0], lo[0], la[la.length - 1], lo[lo.length - 1]);
  if (spread > 150) return buf[buf.length - 1];
  const mid = buf.length >> 1;
  return { lat: la[mid], lon: lo[mid], acc: Math.min(...buf.map((x) => x.acc || 999)) };
}

function queue() {
  try {
    return JSON.parse(localStorage.getItem('trk.q') || '[]');
  } catch {
    return [];
  }
}
function saveQueue(q) {
  localStorage.setItem('trk.q', JSON.stringify(q.slice(-MAX_QUEUE)));
}

async function post(p) {
  const r = await fetch('/api/ingest', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ ...p, imei: $('#imei').value.replace(/\D/g, '') || null, batt }),
  });
  if (!r.ok) throw new Error('http ' + r.status);
}

async function flush() {
  const q = queue();
  if (!q.length) return;
  const keep = [];
  for (const p of q) {
    try {
      await post(p);
    } catch {
      keep.push(p);
    }
  }
  saveQueue(keep);
}

function onFix(pos) {
  const c = pos.coords;
  const acc = c.accuracy ?? 99999;
  const src = classify(acc);

  if (src === 'net' && Date.now() - lastGood < HOLD_MS) {
    say(`<b class="warn">weak fix</b> ±${Math.round(acc)}m, holding`, 'warn');
    return;
  }
  if (src === 'gps') lastGood = Date.now();
  if (src !== 'gps') buf.length = 0;

  buf.push({ lat: c.latitude, lon: c.longitude, acc, ts: Date.now() });
  if (buf.length > 3) buf.shift();

  const f = smooth();
  const moved = last ? dist(last.lat, last.lon, f.lat, f.lon) : Infinity;
  const due = Date.now() - lastSent > 10000;

  say(
    `<b class="live">live</b> ±${Math.round(acc || 0)}m · ${f.lat.toFixed(5)}, ${f.lon.toFixed(5)}<br>` +
      `battery ${batt ?? '?'}% · queued ${queue().length}`,
    'live'
  );

  if (!due || (moved < 25 && Date.now() - lastSent < 60000)) return;

  lastSent = Date.now();
  last = f;
  const payload = { ...f, speed: c.speed, ts: Date.now(), src };
  post(payload).catch(() => {
    const q = queue();
    q.push(payload);
    saveQueue(q);
  });
}

function onErr(e) {
  say(`<b class="err">${e.message}</b><br>check location permission`, 'err');
}

async function start() {
  const rawImei = $('#imei').value.replace(/\D/g, '');
  const imei = rawImei ? completeImei(rawImei) : '';
  if (rawImei && !imei) return say('<b class="err">IMEI fails the check digit</b>, re-read it', 'err');
  if (imei) {
    $('#imei').value = imei;
    localStorage.setItem('trk.imei', imei);
  }

  running = true;
  $('#go').textContent = 'Stop';
  $('#go').classList.add('stop');

  try {
    wake = await navigator.wakeLock?.request('screen');
    wake?.addEventListener('release', async () => {
      if (running) wake = await navigator.wakeLock.request('screen').catch(() => null);
    });
  } catch {}

  try {
    const b = await navigator.getBattery?.();
    if (b) {
      batt = Math.round(b.level * 100);
      b.addEventListener('levelchange', () => (batt = Math.round(b.level * 100)));
    }
  } catch {}

  watchId = navigator.geolocation.watchPosition(onFix, onErr, {
    enableHighAccuracy: true,
    maximumAge: 0,
    timeout: 20000,
  });

  timer = setInterval(flush, 20000);
  say('waiting for a fix');
}

function stop() {
  running = false;
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  clearInterval(timer);
  wake?.release();
  wake = null;
  watchId = null;
  $('#go').textContent = 'Start tracking';
  $('#go').classList.remove('stop');
  say('stopped');
}

$('#go').onclick = () => (running ? stop() : start());
window.addEventListener('online', flush);

const saved = localStorage.getItem('trk.imei');
if (saved) $('#imei').value = saved;
if (!token) say('<b class="err">no token in the URL</b>, reopen the link the dashboard gave you', 'err');