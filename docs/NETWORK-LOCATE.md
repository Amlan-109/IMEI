# Network locate

Locating a device with no software on it. This costs money per query, so it is
off by default and runs in `mock` mode until you add keys.

## Why the MSISDN is required

Every carrier-side API is keyed on the phone number, not the IMEI. The carrier
knows the IMEI of the device attached to a subscription, but no free interface
exposes IMEI to MSISDN. So store the number when you enrol, and keep both.

If you only have an IMEI, your options are a GSMA IMEI database subscription or
a commercial lookup that does both legs for you, usually at 5-10x the price.

## The chain

```
MSISDN  ->  HLR lookup  ->  mcc, mnc, lac, cid (+ MSC address)
        ->  cell lookup ->  lat, lon, radius
        ->  ping stored with src='cell'
```

Step one puts the device in a cell. Step two turns the cell into a coordinate.
Neither step gives you a GPS dot, and the UI must say so.

## Providers

**HLR:** `hlr-lookups.com` is the cheapest easy one at roughly $0.005-0.02 per
query. Others: Twilio Lookup with the line type intelligence add-on, Vonage,
Infobip. All need a business account and, for third-party numbers, a stated
purpose.

**Cell:** OpenCelliD has a free tier and is fine to start. Unwired Labs is
better covered in rural areas and prices per query. Combain is the best
coverage and the most expensive.

## Configure

```env
HLR_PROVIDER=hlr-lookups
HLR_KEY=...
CELL_PROVIDER=opencellid
CELL_KEY=...
CELL_CACHE_TTL=86400
```

Set `HLR_PROVIDER=mock` to exercise the whole pipeline with no key and no spend.
Mock derives a stable fake cell from the number, so repeat calls land in the
same place and the cache behaves realistically.

## Cost control, already in the code

- `cell_cache` memoises CGI to coordinate for `CELL_CACHE_TTL` seconds, default
  one day. A device sitting still in one cell costs one lookup a day, not one a
  minute.
- The endpoint is rate limited to one call per 20 s per device.
- Nothing polls on a timer. You press the button.

A single device polled every five minutes still costs roughly $2-5 a month, so
poll deliberately.

## Limits

- The device must be powered, attached and in coverage. A phone in a drawer with
  no signal has no cell to report.
- Accuracy degrades to tens of kilometres in rural areas.
- Some MVNOs and roaming setups return an HLR that will not resolve a cell.
- Two-step lookups take 5-30 s round trip. The UI shows a spinner, not a promise.

## Legal

Pulling a third party's location through a carrier is closer to a private
investigator arrangement than to your own app. Several aggregators make you
attest a purpose at signup. Record the purpose, keep the MSISDN to IMEI mapping
written down, and honour deletion.
