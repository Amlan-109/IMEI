# Accuracy

## What the agents do

| Step | Web agent | Android agent |
| --- | --- | --- |
| Reject fixes over 120 m | yes, once a fix is held | yes |
| Per-axis median of last 3 | yes | yes |
| Scatter over 150 m sends newest | yes | yes |
| Minimum 10 s between sends | yes | yes |
| Skip when under 25 m in 60 s | yes | yes |
| Hold weak fix while a good one is under 2 min | yes | server side |
| Offline queue | localStorage | file, survives reboot |

Accuracy is sent with every ping and stored, so the map draws a real circle
rather than a fake point.

## What the server does

- Classifies `acc > 500 m` as weak regardless of the reported source.
- Holds a weak fix while a `gps` or `fused` fix is under 120 s old.
- Ignores fixes coarser than a fence's radius when judging that fence.
- Ignores fixes coarser than 120 m when building trip geometry.
- Requires 8 m of movement before a hop counts toward trip distance.

## Expected ranges

| Condition | Range |
| --- | --- |
| Outdoors, clear sky | 5-20 m |
| Outdoors, urban | 20-60 m |
| Indoors near a window | 40-150 m |
| Deep indoors | 150-800 m |
| Network path, urban | 100-600 m |
| Network path, rural | up to 35 km |

## TAC coverage

`data/tac.csv` is a starter set. Brand and model come from the first 8 digits
only, and a wrong row can only mislabel, never move, a point. Load a real dump
with `npm run tac <file>`.