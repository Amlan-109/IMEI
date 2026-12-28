/* Dashboard. Leaflet is global. The token lives in a cookie after first load. */

const $ = (s) => document.querySelector(s);
const qs = new URLSearchParams(location.search);

let k = qs.get('k') || localStorage.getItem('dash.k') || null;
if (qs.get('k')) {
  localStorage.setItem('dash.k', qs.get('k'));
  history.replaceState({}, '', location.pathname);
}

const api = (p, opt = {}) =>
  fetch(p, {
    credentials: 'same-origin',
    ...opt,
    headers: { 'content-type': 'application/json', ...(k ? { 'x-dash': k } : {}), ...(opt.headers || {}) },
  });

async function boot() {
  const probe = await api('/api/verify');
  if (probe.ok) return true;
  if (probe.status !== 401) return true;
  const ask = prompt('Dashboard token');
  if (!ask) return false;
  k = ask;
  localStorage.setItem('dash.k', k);
  return (await api('/api/verify')).ok;
}

const map = L.map('map', { zoomControl: true, worldCopyJump: true }).setView([20, 0], 2);
L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png?key=cb1_2nve_1_afe1da6ca18e958f7724fb54', {
  maxZoom: 19,
  attribution: '&copy; OpenStreetMap &copy; CARTO',
}).addTo(map);

let selected = null;
let ws = null;
let trail = null;
let dot = null;
let ring = null;
let fenceLayer = null;
let pendingFence = null;
let follow = true;

const hud = $('#hud');

function fmt(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return s + 's ago';
  if (s < 3600) return Math.round(s / 60) + 'm ago';
  if (s < 86400) return Math.round(s / 3600) + 'h ago';
  return Math.round(s / 86400) + 'd ago';
}

async function loadList() {
  const r = await api('/api/devices');
  if (!r.ok) return;
  const rows = await r.json();
  const box = $('#list');
  box.innerHTML = '';
  if (!rows.length) box.innerHTML = '<p class="hint">No devices yet.</p>';
  for (const d of rows) {
    const el = document.createElement('div');
    el.className = 'item' + (d.id === selected ? ' on' : '');
    const b = document.createElement('b');
    b.textContent = d.label;
    const s = document.createElement('small');
    s.textContent =
      (d.imei || 'no imei') +
      ' · ' +
      [d.brand, d.model].filter(Boolean).join(' ') +
      (d.last ? ' · ' + fmt(d.last.ts) + ' · ' + (d.last.acc ? Math.round(d.last.acc) + 'm' : '?') : ' · never seen');
    el.append(b, s);
    el.onclick = () => select(d.id);
    box.appendChild(el);
  }
}

$('#add').onclick = async () => {
  const label = $('#label').value.trim();
  const imei = $('#imei').value.trim();
  const msisdn = $('#msisdn').value.trim();
  if (!label) return ($('#addmsg').textContent = 'label required');
  const r = await api('/api/devices', { method: 'POST', body: JSON.stringify({ label, imei, msisdn }) });
  const j = await r.json();
  if (!r.ok) return ($('#addmsg').textContent = j.error || 'failed');
  $('#label').value = '';
  $('#imei').value = '';
  $('#msisdn').value = '';
  await loadList();
  const link = `${location.origin}/track.html?t=${encodeURIComponent(j.token)}`;
  try {
    await navigator.clipboard.writeText(link);
    $('#addmsg').textContent = 'added, agent link copied';
  } catch {
    $('#addmsg').textContent = 'added. open ' + link;
  }
};

async function select(id) {
  selected = id;
  localStorage.setItem('dash.sel', id);
  await loadList();

  if (ws) ws.close();
  for (const l of [trail, dot, ring, fenceLayer]) if (l) l.remove();
  trail = L.polyline([], { color: '#4f9dff', weight: 2, opacity: 0.55 }).addTo(map);
  dot = L.circleMarker([0, 0], { radius: 5, color: '#fff', weight: 1, fillColor: '#4f9dff', fillOpacity: 1 });
  ring = L.circle([0, 0], { radius: 0, color: '#4f9dff', weight: 1, fillOpacity: 0.08 });
  fenceLayer = L.layerGroup().addTo(map);
  hud.textContent = 'selected, waiting for a fix';

  $('#export').href = `/api/devices/${id}/export.csv`;
  $('#history').href = `/history.html?id=${encodeURIComponent(id)}`;

  const r = await api(`/api/devices/${id}/pings`);
  if (r.ok) {
    const rows = await r.json();
    for (const p of rows) push(p, false);
    if (rows.length) {
      showCurrent(rows[rows.length - 1]);
      map.fitBounds(L.latLngBounds(rows.map((p) => [p.lat, p.lon])).pad(0.2), { maxZoom: 16 });
      follow = true;
    }
  }

  const g = await api(`/api/devices/${id}/geofence`);
  if (g.ok) for (const f of await g.json()) drawFence(f);
  await loadEvents();

  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws?id=${encodeURIComponent(id)}`);
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'ping') push(m, true);
    if (m.type === 'geofence') addEvent(`${m.inside ? 'IN' : 'OUT'} ${m.name}`);
  };
  ws.onclose = () => {
    if (selected === id) setTimeout(() => selected === id && select(id), 3000);
  };
}

function showCurrent(p) {
  const acc = p.acc || 0;
  if (!dot._map) dot.addTo(map);
  if (!ring._map) ring.addTo(map);
  dot.setLatLng([p.lat, p.lon]);
  ring.setLatLng([p.lat, p.lon]).setRadius(acc);
  const weak = p.src === 'cell' || p.src === 'net';
  ring.setStyle(weak ? { dashArray: '4 6', opacity: 0.45 } : { dashArray: null, opacity: 1 });
  hud.textContent = `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)} · ±${Math.round(acc)}m · ${p.src} · ${p.batt ?? '?'}%`;
}

function push(p, live) {
  const acc = p.acc || 0;
  trail.addLatLng([p.lat, p.lon]);
  if (!live) return;
  showCurrent(p);
  const weak = p.src === 'cell' || p.src === 'net';
  if (follow) map.setView([p.lat, p.lon], weak ? Math.min(map.getZoom(), 10) : Math.max(map.getZoom(), 15));
  loadList();
}

map.on('dragstart', () => (follow = false));

/* ---------- network fix ---------- */

$('#netfix').onclick = async () => {
  if (!selected) return ($('#netmsg').textContent = 'pick a device first');
  const btn = $('#netfix');
  btn.disabled = true;
  $('#netmsg').textContent = 'asking the carrier...';
  const r = await api(`/api/devices/${selected}/locate`, { method: 'POST' });
  const j = await r.json();
  btn.disabled = false;
  if (!r.ok) return ($('#netmsg').textContent = j.error || 'failed');
  $('#netmsg').textContent = `cell fix ±${Math.round(j.acc)}m in ${j.ms}ms${j.cached ? ' (cached cell)' : ''}${j.held ? ' (held — recent GPS)' : ''}`;
  push(j, true);
  map.setView([j.lat, j.lon], 14);
};

/* ---------- fences ---------- */

map.on('click', (e) => {
  if (!selected) return;
  pendingFence = e.latlng;
  fenceLayer.clearLayers();
  L.circle(pendingFence, {
    radius: Number($('#fradius').value) || 300,
    color: '#e0a030',
    dashArray: '5 5',
    fillOpacity: 0.06,
  }).addTo(fenceLayer);
});

$('#fadd').onclick = async () => {
  if (!selected || !pendingFence) return ($('#addmsg').textContent = 'click the map first');
  const r = await api(`/api/devices/${selected}/geofence`, {
    method: 'POST',
    body: JSON.stringify({
      name: $('#fname').value || 'fence',
      lat: pendingFence.lat,
      lon: pendingFence.lng,
      radius_m: +$('#fradius').value,
    }),
  });
  if (r.ok) {
    fenceLayer.clearLayers();
    pendingFence = null;
    const g = await api(`/api/devices/${selected}/geofence`);
    if (g.ok) for (const f of await g.json()) drawFence(f);
  }
};

function drawFence(f) {
  L.circle([f.lat, f.lon], { radius: f.radius_m, color: '#e0a030', fillOpacity: 0.05 })
    .bindTooltip(`${f.name} · ${f.radius_m}m · exit at ${Math.round(f.radius_m * (1 + f.hysteresis))}m`)
    .addTo(fenceLayer);
}

/* ---------- events ---------- */

async function loadEvents() {
  const r = await api(`/api/devices/${selected}/events`);
  if (!r.ok) return;
  $('#events').innerHTML = '';
  for (const e of await r.json()) {
    addEvent(`${e.kind} ${e.body ? e.body.replace(/[{}\"]/g, '').slice(0, 40) : ''}`);
  }
}

function addEvent(t) {
  const d = document.createElement('div');
  d.textContent = new Date().toLocaleTimeString() + '  ' + t;
  $('#events').prepend(d);
}

(async () => {
  if (!(await boot())) return ($('#hud').textContent = 'token rejected');
  await loadList();
  const saved = localStorage.getItem('dash.sel');
  if (saved) select(saved);
  setInterval(loadList, 15000);
})();