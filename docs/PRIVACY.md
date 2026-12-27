# Privacy and retention

## Lawful basis

An IMEI alone is arguably not personal data. An IMEI joined to a location is.
The basis depends on whose phone it is:

- **Your own devices:** consent, and the agent link is the evidence
- **Family devices:** consent, plus an honest conversation about fences
- **Third-party devices you administer:** written purpose statement, because
  carrier lookups require one

## Retention

`RETENTION_DAYS` defaults to 60, pruner runs every six hours. Thirty to ninety
days is normal. Export before pruning if someone wants history.

## Deletion

Deleting a device cascades to pings, fences and events. Give the user that path
in writing when you enrol them.

## What leaves the machine

Nothing, until you add a lookup provider. Tiles come from CARTO. The phone talks
only to your server. TAC decode is a local CSV. Network locate sends the MSISDN
to the HLR provider and the CGI to the cell provider, nothing else.
