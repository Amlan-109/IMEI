# Google Play declaration

Everything below is copy-paste ready for the Play Console forms. Do not ship the
agent to Play without reading the policy pages yourself first; the console
changes and a rejection costs a week.

## Permissions you declare

`ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `ACCESS_BACKGROUND_LOCATION`,
`FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION`, `RECEIVE_BOOT_COMPLETED`,
`POST_NOTIFICATIONS`, `READ_PHONE_STATE`.

`READ_PHONE_STATE` is only for the IMEI attempt, and the app works without it.

## Background location declaration

**Category:** `Location`

**Use case:** continuous device tracking for the user's own enrolled devices.

**Declaration text:**

> The app records the device's location on a schedule set by the user and sends
> it to a server the user configures. Tracking must continue while the app is
> not in the foreground because the device is typically carried in a pocket,
> bag or vehicle with the screen off, and a foreground-only implementation
> would miss the majority of the movement being recorded. Users start and stop
> tracking explicitly from the main screen.

**If asked for the alternative considered:** WorkManager periodic work is
capped at 15 minutes and drifts under Doze, which is too coarse for a route
record. `PRIORITY_BALANCED_POWER_ACCURACY` in a foreground service was chosen
as the middle ground.

## Video script

Thirty seconds, screen recording, no voice-over needed. Shot list:

1. (0-5 s) Launch, tap **Start**. The system dialog for location appears.
2. (5-12 s) Choose **While using the app**.
3. (12-20 s) Tap **Start** again. The second dialog appears, choose **Allow all
   the time**. Put on-screen text: "second dialog, Android 11 and up".
4. (20-25 s) Open the persistent notification. Point at it: "this is the
   foreground service keeping tracking alive with the screen off".
5. (25-30 s) Lock the screen, wait, unlock, show the status line still counting.

Upload it unlisted to YouTube, paste the link.

## Data safety form

- **Location, approximate and precise:** collected, not shared with third
  parties by the developer, encrypted in transit if the user's server is HTTPS
- **Purpose:** app functionality
- **Optional:** yes, the app runs and shows status without a server configured
- **Deletion:** user deletes the device in their own server; state that in the
  description
- **Device identifiers:** IMEI if readable, otherwise Android ID. Collected.
- **No advertising ID, no analytics SDK**

## Store listing permission justifications

Location: "Records the device's position so the user can see its route on their
own server."

Background location: "Keeps recording when the screen is off, which is the
normal carrying state for a tracked device."

READ_PHONE_STATE: "Reads the IMEI to label the device. Falls back to Android ID
where the IMEI is not readable."

POST_NOTIFICATIONS: "Shows the required ongoing notification for the location
foreground service."

## Manifest specifics that get builds rejected

- `android:foregroundServiceType="location"` on the service, exactly
- `FOREGROUND_SERVICE_LOCATION` declared, not just `FOREGROUND_SERVICE`
- `ACCESS_BACKGROUND_LOCATION` requested in a **second** dialog after fine
  location is granted, not bundled in the first array
- targetSdk current within one version of the Play requirement

## Privacy policy, minimum content

Who operates the server, what is stored, the retention window, the deletion
path, and a contact. Host it somewhere stable and link it in the listing and the
console. `docs/PRIVACY.md` is a starting skeleton, not a finished policy.

## Review prep

- Test account or a public demo server so the reviewer can actually see a ping
- A note in the review instructions: "server URL and token are on the first
  screen; a demo server is at ..."
- Expect one rejection on the background location video. Reshoot tighter rather
  than arguing.
