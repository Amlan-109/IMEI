# IMEI Tracker

Self-hosted location tracking keyed by IMEI. Free by default, with an optional
paid network path for devices you do not control.

An IMEI is a serial number. It lives in carrier signalling and broadcasts
nothing. So this build keeps the IMEI as the **primary key** and gets position
from software on the handset, at 5-20 m. When you need a device with no
software on it, the network path in `docs/NETWORK-LOCATE.md` does HLR to cell ID
to coordinate, at cell precision and roughly a cent a query.

The IMEI is typed once on the agent page and adopted by the server after a Luhn
check, so the key and the position arrive together.

## Requirements

- Node **22.13 or newer** (`node:sqlite` is flag-free from there)
- Nothing else. SQLite is bundled, no accounts, no cloud.

## Files

| Path | Role |
| --- | --- |
| `server.js` | boot: env, listen, prune, shutdown |
| `app.js` | Express + SQLite + WebSocket API |
| `db.js` | schema and migrations |
| `lib/tac.js` | Luhn, check digit, offline TAC decode |
| `lib/netlocate.js` | HLR and cell-ID lookup providers, with cache |
| `lib/trips.js` | Trip segmentation for history and replay |
| `public/` | Dashboard, agent page, trip replay |
| `scripts/simulate.js` | Fake walk through the API |
| `scripts/import-tac.js` | Load a TAC dump |
| `android/` | Gradle project for a background agent |
| `docs/` | Accuracy, network locate, Play Store, deployment, privacy, security |
| `test/` | `node --test` suite |

## Quickstart

```
git clone https://github.com/Amlan-109/IMEI && cd IMEI
npm install
cp .env.example .env
node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"   # paste into DASH_TOKEN
npm start
```

Open `http://localhost:3000/?k=YOUR_DASH_TOKEN`. The token is exchanged for a
cookie and stripped from the URL on first load.

Add a device, copy the agent link, open it on the phone. Everything works with
no accounts and no keys. Network locate stays in mock mode until you add one.

If `DASH_TOKEN` is missing or still the placeholder, the server generates one
and prints it. Paste it into `.env` to keep it across restarts.

## Exposing it

```
cloudflared tunnel --url http://localhost:3000
```

Or a free-tier VM, see `docs/DEPLOY-FREE.md`. Quick tunnels change hostname on
every restart, so re-copy the agent link.

Put a real token in front of it before you expose it, and read
`docs/SECURITY.md` for what the tokens do and do not protect.

## Accuracy

- Outdoors, clear sky: 5-20 m, 95%+ inside 25 m
- Outdoors, urban: 20-60 m
- Indoors near a window: 40-150 m
- Deep indoors: 150-800 m via WiFi and cell
- Network path, urban: 100-600 m
- Network path, rural: up to 35 km

Both agents drop fixes worse than 120 m and send the per-axis median of the last
three unless they scatter past 150 m. Accuracy is stored per ping and drawn as a
circle. Weak fixes are held while a good one is fresher than two minutes.

## The limits

The IMEI is typed, not read. Web pages cannot touch it, and Android 10+ blocks
`getImei()` without carrier privileges. Both agents ask for `*#06#` and validate
with Luhn, completing a 14-digit prefix if you miss the last digit.

Mobile browsers suspend background tabs. Safari stops on screen lock. Use the
Android agent past an hour.

`data/tac.csv` ships with a starter table. Run `npm run tac <dump>` with an
Osmocom TAC dump for full brand coverage.

## Tests

```
npm test
```

MIT licensed.