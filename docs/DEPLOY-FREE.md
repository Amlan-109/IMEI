# Free deployment

## Cloudflare quick tunnel

```
npm start
cloudflared tunnel --url http://localhost:3000
```

The hostname changes on every restart, so re-copy agent links. Fine for testing,
poor for anything long-lived.

## Small VM

1. Node 22.13 or newer.
2. `git clone`, `npm ci`, `.env` with a real `DASH_TOKEN`.
3. Run behind Caddy or nginx for TLS. Both are one-line configs.
4. `systemd` unit with `Restart=always`, `EnvironmentFile=/srv/imei/.env`.

Bind nothing public except the proxy. The app listens on all interfaces by
default, so firewall `3000` off if the proxy is on the same host.

## Docker

```
cp .env.example .env      # set DASH_TOKEN
docker compose up -d
```

Data lands in the `tracker-data` volume. The container runs unprivileged.

## Retention

`RETENTION_DAYS` defaults to 60. Pruning runs every 6 hours and checkpoints the
WAL. Set it lower on a tiny disk.