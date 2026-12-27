# Accuracy

## Device path

| Condition | Typical error | Notes |
| --- | --- | --- |
| Outdoors, clear sky | 5-20 m | 95%+ of fixes inside 25 m |
| Outdoors, urban canyon | 20-60 m | multipath, still usable |
| Indoors, near window | 40-150 m | WiFi assist helps |
| Indoors, deep | 150-800 m | cell and IP fallback |

You asked for 80-85%. The pipeline reaches that by refusing to send garbage:

1. `enableHighAccuracy: true` and `maximumAge: 0` on every request
2. Fixes worse than 120 m are dropped while a better one is in hand
3. Position is the median of the last three accepted fixes
4. If those three spread past 150 m the newest wins instead, so a mover does not lag
5. Pings go at most every 10 s, or on 25 m of movement after a minute of stillness
6. Accuracy is stored per ping and drawn as a circle

The same logic is in the Android service.

## Network path

Cell precision is a different scale. Urban 100-600 m, rural up to 35 km, and the
stored `acc` is what the provider reports for the cell radius, so the map draws
a correspondingly large circle. See `docs/NETWORK-LOCATE.md`.

## Filling the TAC table

`data/tac.csv` is a stub. The Osmocom database is public:

```bash
curl -s https://tacdb.osmocom.org/export/tacdb.csv -o data/tac.csv
```

Keep the first 8 digits and the `tac,brand,model` shape. A wrong row only
mislabels the brand, never the position.
