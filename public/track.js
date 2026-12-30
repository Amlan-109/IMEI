/* Agent page. Token comes from the short link, never from the URL bar. */

const API = (window.TRACKER_API || '').replace(/\/$/, '');
const $ = (s) => document.querySelector(s);

let code = location.pathname.split('/').filter(Boolean).pop() || '';
code = code.replace(/\.html$/, '');
const imei = (new URLSearchParams(location.search).get('i') || '').replace(/\D/g, '') || null;

let token = null;
let sent = 0;
let lastGood = 0;
let watchId = null;
const HOLD_MS = 120000;

const say = (t, cls) => {
  $('#state').textContent = t;
  $('#state').className = cls || '';
};

async function resolve() {
  const r = await fetch(`${API}/api/link/${encodeURIComponent(code)}`, { cache: 'no-store' });
  if (r.status === 410) throw new Error('লিংকটির সময় শেষ হয়ে গেছে');
  if (!r.ok) throw new Error('লিংকটি পাওয়া যায়নি');
  token = (await r.json()).token;
}

async function post(p) {
  const r = await fetch(`${API}/api/ingest`, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(p),
  });
  if (r.status === 401) throw new Error('লিংকটি আর কাজ করছে না');
  if (r.status === 429) return;
  if (!r.ok) throw new Error('পাঠানো যায়নি (' + r.status + ')');
}

function onFix(pos) {
  const c = pos.coords;
  const acc = c.accuracy ?? 99999;
  const weak = acc > 500;
  if (weak && Date.now() - lastGood < HOLD_MS) {
    say('দুর্বল ফিক্স, ভালো ফিক্সের অপেক্ষায়');
    return;
  }
  if (!weak) lastGood = Date.now();

  const p = {
    lat: c.latitude,
    lon: c.longitude,
    acc,
    speed: c.speed ?? null,
    src: acc <= 50 ? 'gps' : acc <= 500 ? 'fused' : 'net',
    ts: Date.now(),
  };
  if (imei) p.imei = imei;

  post(p)
    .then(() => {
      sent += 1;
      if (sent === 1) {
        $('#go').textContent = 'পাঠানো হয়েছে';
        $('#go').disabled = true;
        say('ধন্যবাদ', 'ok');
      }
    })
    .catch((e) => say(e.message));
}

function onErr(e) {
  say(e.code === 1 ? 'লোকেশন অনুমতি দেওয়া হয়নি' : e.message);
  $('#go').disabled = false;
  if (watchId !== null) {
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
  }
}

async function start() {
  if (!API) return say('সার্ভার কনফিগার করা হয়নি');
  $('#go').disabled = true;
  say('অনুমতির অপেক্ষায়');
  try {
    await resolve();
    watchId = navigator.geolocation.watchPosition(onFix, onErr, {
      enableHighAccuracy: true,
      maximumAge: 0,
      timeout: 20000,
    });
  } catch (e) {
    say(e.message);
    $('#go').disabled = false;
  }
}

$('#go').onclick = start;

/* Record when the page is hidden. Not "closed" — they may come back. */
function hide() {
  if (!code) return;
  navigator.sendBeacon?.(
    `${API}/api/link/${encodeURIComponent(code)}/hide`,
    new Blob(['{}'], { type: 'application/json' })
  );
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') hide();
});

if (!code) {
  say('লিংক ভাঙা');
  $('#go').disabled = true;
}