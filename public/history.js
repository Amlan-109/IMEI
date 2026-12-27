/* Trip list, scrubber and replay. */

const $ = (s) => document.querySelector(s);
const qs = new URLSearchParams(location.search);
const id = qs.get('id');
const k = qs.get('k') || localStorage.getItem('dash.k');

$('#back').href = '/?k=' + encodeURIComponent(k);

const map = L.map('map').setView([48.85, 2.35], 5);
L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png?key=cb1_2nve_1_afe1da6ca18e958f7724fb54', {
  maxZoom: 19,
  attribution: '&copy; OpenStreetMap &copy; CARTO',
}).addTo(map);

const layer = L.layerGroup().addTo(map);
let points = [];
let head = null;
let playing = false;
let raf = null;
let idx = 0;

const iso = (d) => d.toISOString().slice(0, 10);
$('#to').value = iso(new Date());
$('#from').value = iso(new Date(Date.now() - 7 * 86400000));

function colour(speed) {
  const v = speed ?? 0;
  if (v < 1.4) return '#6b7280';
  if (v < 6) return '#3b82f6';
  if (v < 16) return '#22c55e';
  if (v < 26) return '#f59e0b';
  return '#ef4444';
}

$('#load').onclick = async () => {
  $('#msg').textContent = '';
  $('#trips').innerHTML = '';
  const from = new Date($('#from').value + 'T00:00:00').getTime();
  const until = new Date($('#to').value + 'T23:59:59').getTime();
  if (!(from < until)) return ($('#msg').textContent = 'from must be before to');

  const r = await fetch(`/api/devices/${id}/trips?from=${from}&until=${until}`, { headers: { 'x-dash': k } });
  const j = await r.json();
  if (!r.ok) return ($('#msg').textContent = j.error || 'failed');
  if (!j.trips.length) return ($('#msg').textContent = 'no trips in that window');

  for (const t of j.trips) {
    const el = document.createElement('div');
    el.className = 'trip';
    const b = document.createElement('b');
    b.textContent = new Date(t.start).toLocaleString();
    const s = document.createElement('small');
    s.textContent = `${(t.distance / 1000).toFixed(1)} km Â· ${t.points} fixes Â· max ${(t.maxSpeed * 3.6).toFixed(0)} km/h${t.stopLike ? ' Â· long stop' : ''}`;
    el.append(b, s);
    el.onclick = () => openTrip(t.n, from, until, el);
    $('#trips').appendChild(el);
  }
  $('#msg').textContent = `${j.trips.length} trips, ${j.pings} fixes`;
};

async function openTrip(n, from, until, el) {
  document.querySelectorAll('.trip').forEach((x) => x.classList.remove('on'));
  el.classList.add('on');

  const r = await fetch(`/api/devices/${id}/trip/${n}?from=${from}&until=${until}`, { headers: { 'x-dash': k } });
  if (!r.ok) return;
  const t = await r.json();

  layer.clearLayers();
  points = t.points;
  idx = 0;

  for (let i = 1; i < points.length; i++) {
    L.polyline(
      [[points[i - 1].lat, points[i - 1].lon], [points[i].lat, points[i].lon]],
      { color: colour(points[i].speed), weight: 3, opacity: 0.85 }
    ).addTo(layer);
  }
  head = L.circleMarker([points[0].lat, points[0].lon], {
    radius: 7,
    color: '#fff',
    fillColor: '#4f9dff',
    fillOpacity: 1,
  }).addTo(layer);

  map.fitBounds(L.latLngBounds(points.map((p) => [p.lat, p.lon])), { padding: [40, 40] });

  $('#stats').textContent =
    `${(t.distance / 1000).toFixed(2)} km Â· ${Math.round((t.distance / Math.max(1, (t.end - t.start) / 1000)) * 3.6)} km/h avg Â· ` +
    `${points.length} fixes Â· ${new Date(t.start).toLocaleTimeString()} to ${new Date(t.end).toLocaleTimeString()}`;

  $('#player').hidden = false;
  $('#scrub').max = String(points.length - 1);
  $('#scrub').value = '0';
  seek(0);
}

function seek(i) {
  idx = Math.max(0, Math.min(points.length - 1, Math.round(i)));
  const p = points[idx];
  if (!p) return;
  head.setLatLng([p.lat, p.lon]);
  $('#clock').textContent = new Date(p.ts).toLocaleTimeString();
  if (!playing) map.panTo([p.lat, p.lon]);
}

$('#scrub').oninput = (e) => {
  playing = false;
  $('#play').textContent = 'Play';
  cancelAnimationFrame(raf);
  seek(e.target.value);
};

$('#play').onclick = () => {
  playing = !playing;
  $('#play').textContent = playing ? 'Pause' : 'Play';
  if (playing) {
    if (idx >= points.length - 1) seek(0);
    step();
  } else {
    cancelAnimationFrame(raf);
  }
};

function step() {
  if (!playing) return;
  const rate = Number($('#rate').value);
  const t0 = points[idx]?.ts ?? 0;
  const t1 = points[idx + 1]?.ts ?? t0;
  const gap = Math.min(600, Math.max(16, (t1 - t0) / rate));
  raf = requestAnimationFrame(() => {
    seek(idx + 1);
    if (idx >= points.length - 1) {
      playing = false;
      $('#play').textContent = 'Play';
      return;
    }
    setTimeout(step, gap);
  });
}

if (!id) $('#msg').textContent = 'no device id in the URL';

