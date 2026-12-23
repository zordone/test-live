# Manual testing

What the automated checks (`yarn test:integration`, `yarn test:smoke`) can't cover: real Safari, a real iPhone, the install of a downloaded `.dmg`, subtitles by eye and A/V sync by ear. This checklist is for the app, over HTTPS. Android is not part of it: it is expected to work and gets fixed separately if it doesn't.

## Before you start

1. Put the Mac and the iPhone on the **same Wi-Fi**. The phone needs no internet: the app serves the test page and the player libraries itself.
2. Install the app (part A below: the install is itself a check) and launch it.
3. **HTTPS:** in **App settings → HTTPS**, turn HTTPS on.
   - **Trust on this Mac**, if it says the Mac doesn't trust the certificate yet: macOS asks for your password once.
   - **Set up a device** on the iPhone, if it doesn't trust it yet. The CA is "mkcert `<user>@<hostname>`" under Settings → General → About → Certificate Trust Settings, and it needs full trust turned on there.
   - The Stream URLs card then shows `https://` URLs: `localhost` for this Mac, the Mac's IP for other devices.
4. **Channel:** open the settings of **Default**, turn **DVR** on (30 min), save, and click **Start**.
5. **Test page** (it isn't linked from the app): `https://localhost:7358/player.html` on the Mac, and `https://<Mac IP>:7358/player.html` on the iPhone, with the IP from the Stream URLs card's Network URLs. If App settings shows other ports, use those.
   - Pick the channel, a **Format** and a **Player**, then press **Load**.
   - The **log area** shows player errors and media element events: `ended`, `pause`, `waiting`, `stalled`, `playing`, with `t` / `bufEnd` / `dur`. A stall shows as `waiting`. A player that gave up shows as `ended` / `pause`.
   - **Live controls:** the page has buttons for them on the Mac only. On the iPhone, use the app's own buttons.
   - **Switches:** *hls.js: live duration Infinity* (`&infinity=1`). Shaka's HLS prefetch stays off.
   - **URL options:** `?fmt=hls|dash&lib=hlsjs|shaka|dashjs|native` preselects the format and the player.

## A. Install from a downloaded `.dmg`

The `.dmg` must arrive the way a teammate gets it, so that it carries the **quarantine flag**. A copy built on this Mac has no flag and opens without any check.

1. Quit Test Live if it runs, and move `/Applications/Test Live.app` to the Trash.
2. Send `dist/Test-Live-<version>-arm64.dmg` to yourself (Slack, or upload it somewhere and download it in the browser). Download it into `~/Downloads`.
3. Check the flag: `xattr -p com.apple.quarantine ~/Downloads/Test-Live-<version>-arm64.dmg` prints a value (no "No such xattr").
4. Open the `.dmg` and drag **Test Live** to **Applications**. Check that the window looks as designed: the hill, the arrow, the labels readable.
5. Launch it from Applications. **Expected:** macOS says it can't check the app. Click **Done**.
6. **System Settings → Privacy & Security**, scroll down: **Open Anyway** next to "Test Live was blocked". Click it and confirm (password or Touch ID). **Expected:** the app opens. Later launches open without asking.
7. Start **Default**. **Note:** does macOS ask whether Test Live may accept incoming network connections? Both answers are a finding: write down which one you got. Check **System Settings → Network → Firewall** (on or off; under **Options**, whether Test Live is listed).
8. Play the stream's **Network** HLS URL on the iPhone (scan the QR code). **Expected:** it plays.

## B. What to check (each row of the matrix)

| # | Check | Expected |
|---|---|---|
| 1 | **Starts playing** | Within a few seconds. On the iPhone, tap play (sound needs a tap). |
| 2 | **Latency** | The burned-in clock is ~20 s (native HLS) to ~30 s (Shaka DASH) behind the Mac's clock. Stalls add to it for good: these players don't catch up with live by default. |
| 3 | **Overlay** | Clock with date and UTC; rendition label; `Program N  mm:ss / 15:00  Next HH:MM`; progress bar. |
| 4 | **Subtitles** | **English** and **Magyar** in the player's menu (DASH too, no longer "en (en)"), off at the start. Cues like `[EN] 14:32:07 · Program 3` follow the clock. |
| 5 | **Program change** | Click **Program change**. After ~20–30 s: a new background color, the program number + 1 at `00:00`, and **a short beep with the color change, and only then**: no beep in between. Unmute for this: the test page's video starts muted. |
| 6 | **DVR** | Seek back ~10 min: older content plays (an older clock), and jumping back to live works. macOS Safari's own controls show **no scrubber** for live streams; seek from the console instead: `v = document.getElementById('v'); v.currentTime -= 600`. |
| 7 | **Outage** | **Start outage**: after ~20–30 s the player stalls. **End outage**: playback resumes by itself, with a jump in the clock (the gap). Do it at least twice, once aligned (part D). |
| 8 | **End / Go live again** | **End stream**: the player reaches the end and stops. **Go live again**: every player needs **Load** again. That is expected (HLS `EXT-X-ENDLIST`, DASH final MPD): Play alone restarts the old window or does nothing. The app's preview reloads by itself. |

## C. Device and player matrix

All over **HTTPS**.

| # | Device | Format + player | Why |
|---|---|---|---|
| 1 | Mac Safari | HLS + **Native (Safari)** | Safari's own HLS engine (the same as the iPhone's) |
| 2 | Mac Safari | HLS + **hls.js** | Safari's MSE path. Includes the aligned outage (part D), with the default config and with *live duration Infinity*. |
| 3 | Mac Safari | DASH + **Shaka** | Safari's MSE path for DASH |
| 4 | iPhone Safari | HLS + **Native (Safari)** on the test page | The most important iOS case |
| 5 | iPhone Safari | The **Network** HLS URL opened directly (QR code from the app) | The fullscreen native player, its CC menu, and the QR code path |
| 6 | iPhone Safari | DASH + **Shaka** on the test page | ManagedMediaSource (iOS 17.1 and later) |

Mac Chrome with hls.js, Shaka and dash.js is covered by the automated browser check.

## D. Aligned outages (Safari + hls.js)

With 6 s segments, the audio ends exactly at the video boundary when the segment number is a multiple of 4 (6 s at 48 kHz is 281.25 AAC frames). With hls.js's default `liveDurationInfinity: false`, Safari then *ends* playback at an outage instead of stalling. This is a known hls.js pitfall, not our bug. Headless Chrome doesn't end there, so only this manual check covers it.

To start an outage at such a boundary, fire it from the Mac's Terminal with `?at=<segment>`. Use the port of HTTP or HTTPS (`-k` isn't needed once the Mac trusts the CA):

```bash
CH=$(curl -s http://localhost:7357/channels.json | node -pe 'JSON.parse(require("fs").readFileSync(0)).find(c => c.name === "Default").id')
AT=$(curl -s http://localhost:7357/api/ch/$CH/state | node -pe 'Math.ceil(JSON.parse(require("fs").readFileSync(0)).nextBoundary / 4) * 4')
curl -s -X POST "http://localhost:7357/api/ch/$CH/outage?at=$AT"; echo
```

The answer's `events` list the outage at segment `$AT` (≡ 0 mod 4), which is ≤ 24 s away. End it with **End outage** in the app (or the same POST without `?at`) after ~40 s.

**Expected** on row 2: with the default config, the player stops for good (`ended` in the log, `dur` = `bufEnd`). With *live duration Infinity* on, it recovers. The other rows recover in both cases.

## Reporting back

For each row, a ✅ / ❌ per check is enough. For anything odd, add the lines from the page's log area, or a screenshot of the video. Note the date and the build you tested. Expected player behavior (what isn't a failure) is listed in `docs/engine.md`, "Player behavior". When a run shows something new, add it there.
