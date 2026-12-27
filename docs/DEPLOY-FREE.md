# Free deployment

The phone must reach the server over the public internet. In order of pain:

## 1. Cloudflare quick tunnel (five minutes, free, no account)

```bash
npm start
cloudflared tunnel --url http://localhost:3000
```

Cloudflare prints an `https://something.trycloudflare.com` URL. HTTPS matters:
geolocation and wake lock both require a secure origin.

The hostname changes every restart. Re-copy the agent link each time. The laptop
must stay awake, so this is a test setup.

## 2. Free-tier VM (permanent, still free)

Oracle Cloud Always Free gives an ARM instance with no expiry. Run the app there
behind Caddy:

```
tracker.example.com {
  reverse_proxy 127.0.0.1:3000
}
```

Caddy fetches the certificate itself. systemd the node process so it survives
reboot. Render and Fly have free tiers but ephemeral disks, so back up
`tracker.db` or move to a volume.

## 3. Home server plus named tunnel

A Pi on your own network with a named Cloudflare tunnel or Tailscale Funnel.
Free, permanent, data stays home.

## Hardening once public

- `DASH_TOKEN` long and random, never reused
- Cloudflare Access in front of `/?k=` if you want a login
- `RETENTION_DAYS` down to 30
- Cron a backup of `tracker.db`
