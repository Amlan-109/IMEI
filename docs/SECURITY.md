# Security

Two secrets, two purposes.

| Secret | Where | Grants |
| --- | --- | --- |
| `DASH_TOKEN` | your browser only | everything: create, read, delete, locate |
| device `token` | the agent link | post pings for that one device |

## Dashboard token

- Never shipped to a device.
- Exchanged for an `HttpOnly`, `SameSite=Lax` cookie on first use, then removed
  from the URL, so it stops appearing in history and `Referer`.
- Accepted three ways for scripting: `x-dash` header, `?k=`, cookie. Compared in
  constant time.
- Regenerate by editing `.env`. Existing cookies go stale immediately.

Treat it like a password. Anyone holding it can read every device's position.

## Device token

Lives in the agent URL. Anyone with the link can post pings as that device. It
cannot read anything. Revoke by deleting and re-adding the device, which mints a
new token.

## Headers

`X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`
and a `default-src 'none'` CSP with explicit allowances for unpkg and the tile
CDN. All user data reaches the DOM through `textContent`.

## Transport

Plain HTTP is fine on localhost. Anything exposed should be HTTPS, which the
Cloudflare tunnel gives you for free. The Android agent permits cleartext so a
LAN address works, and that is the one place a passive sniffer could read a
token.

## Rate limits

- ingest: 300 per minute per device
- network locate: one per 20 s per device, plus `LOCATE_BUDGET_PER_HOUR` across
  everything, because each call costs money

## Backups

Android has `allowBackup="false"`, so a device token in a cloud backup cannot
outlive a rotation. The SQLite file is yours to back up; it contains every
position and every token.

## Not covered

No multi-user accounts, no per-device read scoping, no audit of who viewed what.
One token is one tenant.