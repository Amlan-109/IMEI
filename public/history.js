/* Trip replay. Token comes from the cookie; ?k= still works. */

const $ = (s) => document.querySelector(s);
const qs = new URLSearchParams(location.search);
const id = qs.get('id');
let k = qs.get('k') || localStorage.getItem('dash.k') || null;
if (qs.get('k')) {
  localStorage.setItem('dash.k', qs.get('k'));
  history.replaceState({}, '', location.pathname + '?id=' + encodeURIComponent(id));
}

const api = (p) =>
  fetch(p, { credentials: 'same-origin', headers: k ? { 'x-dash': k } : {} });

const map = L.map('map', { worldCopyJump: true }).setView([20, 0], 2);
L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
  maxZoom: 19,
  attribution: '&copy; OpenStreetMap &copy; CARTO',
}).addTo(map);

let playLine = null;
let cursor = 0;
let playing = false;
let timer = null;
let points = [];

const secs = (ms) => (ms / 1000).toFixed(0) + 's';

async function loadTrips() {
  const from = new Date($('#from').value || Date.now() - 86400000).getTime();
  const until = new Date($('#until').value || Date.now()).getTime();
  const r = await api(`/api/devices/${id}/trips?from=${from}&until=${until}`);
  if (!r.ok) return;
  const { trips } = await r.json();
  const box = $('#trips');
  box.innerHTML = '';
  if (!trips.length) box.innerHTML = '<p class="hint">No trips in that range.</p>';
  for (const t of trips) {
    const el = document.createElement('div');
    el.className = 'item';
    el.innerHTML = '';
    const b = document.createElement('b');
    b.textContent = new Date(t.start).toLocaleString();
    const s = document.createElement('small');
    s.textContent = `${(t.distance / 1000).toFixed(2)} km · ${t.points} points · stopped ${secs(t.stoppedMs)} · max ${(t.maxSpeed * 3.6).toFixed(0)} km/h`;
    el.append(b, s);
    el.onclick = () => play(t.n, from, until);
    box.appendChild(el);
  }
}

async function play(n, from, until) {
  const r = await api(`/api/devices/${id}/trip/${n}?from=${from}&until=${until}`);
  if (!r.ok) return;
  const trip = await r.json();
  points = trip.points;
  cursor = 0;
  if (playLine) playLine.remove();
  playLine = L.polyline([], { color: '#4f9dff', weight: 3 }).addTo(map);
  map.fitBounds(L.latLngBounds(points.map((p) => [p.lat, p.lon])).pad(0.2), { maxZoom: 17 });
  clearTimeout(timer);
  playing = true;
  step();
}

function step() {
  if (!playing || cursor >= points.length) return;
  const p = points[cursor++];
  playLine.addLatLng([p.lat, p.lon]);
  $('#hud').textContent = `${new Date(p.ts).toLocaleTimeString()} · ±${Math.round(p.acc || 0)}m · ${p.src}`;
  timer = setTimeout(step, Math.min(400, Math.max(60, (points[cursor]?.ts ?? p.ts) - p.ts)));
}

$('#run').onclick = loadTrips;
$('#pause').onclick = () => {
  playing = !playing;
  clearTimeout(timer);
  if (playing) step();
};

if (!id) $('#hud').textContent = 'no device id';
else loadTrips();