# IMEI Tracker

Self-hosted location tracking keyed by IMEI. Free by default, with an optional
paid network path for devices you do not control.

An IMEI is a serial number. It lives in carrier signalling and broadcasts
nothing. So this build keeps the IMEI as the **primary key** and gets position
from software on the handset, at 5-20 m. When you need a device with no
software on it, the network path in `docs/NETWORK-LOCATE.md` does HLR to cell ID
to coordinate, at cell precision and roughly a cent a query.

## Files

| Path | Role |
| --- | --- |
| `server.js` | Express + SQLite + WebSocket API |
| `db.js` | Schema and migrations |
| `lib/tac.js` | Luhn check and offline TAC decode |
| `lib/netlocate.js` | HLR and cell-ID lookup providers, with cache |
| `lib/trips.js` | Trip segmentation for history and replay |
| `public/` | Dashboard, agent page, trip replay |
| `scripts/simulate.js` | Fake walk through the API |
| `android/` | Gradle project for a background agent |
| `docs/` | Accuracy, network locate, Play Store, deployment, privacy |

## Quickstart

```bash
unzip imei-tracker.zip && cd imei-tracker
npm install
cp .env.example .env
node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"   # paste into DASH_TOKEN
npm start
```

Open http://localhost:3000/?k=YOUR_DASH_TOKEN

Add a device, copy the agent link, open it on the phone. Everything works with
no accounts and no keys. Network locate stays in mock mode until you add one.

## Exposing it

```bash
cloudflared tunnel --url http://localhost:3000
```

Or a free-tier VM, see `docs/DEPLOY-FREE.md`. Quick tunnels change hostname on
every restart, so re-copy the agent link.

## Accuracy

- Outdoors, clear sky: 5-20 m, 95%+ inside 25 m
- Outdoors, urban: 20-60 m
- Indoors near a window: 40-150 m
- Deep indoors: 150-800 m via WiFi and cell
- Network path, urban: 100-600 m
- Network path, rural: up to 35 km

Fixes worse than 120 m are dropped, position is the median of three, accuracy
is stored per ping and drawn as a circle.

## The limits

The IMEI is typed, not read. Web pages cannot touch it, and Android 10+ blocks
`getImei()` without carrier privileges. Both agents ask for `*#06#` and validate
with Luhn.

Mobile browsers suspend background tabs. Safari stops on screen lock. Use the
Android agent past an hour.

MIT licensed.
