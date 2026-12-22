# Manual testing: POC on Safari and iPhone

> This checklist was written for the POC (retired at the end of M2; its code is in git history). M6 rewrites it for the app, over HTTPS. Until then, `yarn engine` and its test page replace `cd poc && yarn start:lan` (see `docs/engine.md`): ports 7357 (HTTP) / 7358 (HTTPS) instead of 8080, and the control routes are per channel (`/api/ch/default/…`).

What the automated checks can't cover: real Safari, real phones, subtitles by eye, A/V sync by ear.

## Before you start

1. ~~Wait for POC round 2~~ (done).
2. Put the Mac and the phones on the **same Wi-Fi**. The phones also need internet, because the test page loads hls.js / Shaka from a CDN.
3. Start the POC so other devices can reach it:
   ```bash
   cd poc
   yarn start:lan
   ```
   When macOS asks whether **node** may accept incoming connections, click **Allow**.
4. Find the Mac's addresses (the server log also prints them):
   ```bash
   scutil --get LocalHostName    # → <name>, use http://<name>.local:8080
   ipconfig getifaddr en0        # → IP, use http://<ip>:8080 (works when `.local` doesn't)
   ```
5. Test page: `http://<address>:8080/player.html`. Pick a **Format** and **Player**, press **Load**. The buttons below the video trigger the live controls, and the log area shows player errors.

The POC is plain HTTP. That's fine here (no DRM); HTTPS comes with the real app.

## What to check (each device / player combination)

| # | Check | Expected |
|---|---|---|
| 1 | **Starts playing** | Within a few seconds. On iPhone, tap play (sound needs a tap). |
| 2 | **Latency** | The burned-in clock is ~20 s (native HLS) to ~30 s (Shaka DASH) behind the Mac's clock. Stalls add to it for good (no live catch-up by default). |
| 3 | **Overlay** | Clock, rendition label (720p / 360p), `Program N`, `mm:ss / 15:00`, next change time, progress bar. |
| 4 | **Subtitles** | Pick English / Hungarian in the page's Subtitles menu (or the CC button in native players). Cues like `[EN] 14:32:07 · Program 3` follow the clock. |
| 5 | **Program change** | Press **Program change**. After ~20–30 s (≤ one segment to take effect + the player's live delay) the background color switches and the program number increases. A/V sync: the **POC beeps every 4 s**, on the clock's multiples of 4 s (the app will beep only at program changes). |
| 6 | **DVR** | Drag the scrubber back ~10 min: older content plays (older clock); jumping back to live works. macOS Safari's built-in controls show **no scrubber** for live: check with the console instead (`v = document.getElementById('v'); v.currentTime -= 600`). |
| 7 | **Outage** | Press **Outage on/off** once: after ~20–30 s the player stalls. Press it again: playback resumes by itself, with a jump in the clock (the gap). Do it at least twice, and include one outage whose first missing segment is a multiple of 4 (see below). Only toggle while the stream is live. |
| 8 | **End / Go live again** | **End stream**: the player reaches the end and stops. **Go live again** (press once): every player needs **Load** again. That is expected (HLS `EXT-X-ENDLIST`, DASH final MPD); Play alone restarts the old window or does nothing. |

### Test page tools

- The log area shows player errors **and** media element events (`ended`, `pause`, `waiting`, `stalled`, `playing`, with `t` / `bufEnd` / `dur`). A stall shows as `waiting`; a player that gave up shows as `ended` / `pause`.
- URL parameters: `?fmt=hls|dash&lib=hlsjs|shaka|dashjs|native` preselects the player; `&infinity=1` starts hls.js with `liveDurationInfinity: true`.
- **Aligned outages:** with 6 s segments, the audio ends exactly at the video boundary when the segment number is a multiple of 4. Default hls.js on Safari then *ends* instead of stalling (see `manual-testing-results.md`). To hit that case on purpose, fire the outage from the Mac when the next segment boundary is a multiple of 4: `/api/state` → `max(maxCommitted, currentSeg) + 1`, then `curl -X POST http://localhost:8080/api/outage` (the response's `seg` must be ≡ 0 mod 4).

## Device / player matrix

| Device | Format + player | Why |
|---|---|---|
| Mac Safari | HLS + **Native (Safari)** | Safari's own HLS engine (same as iPhone) |
| Mac Safari | HLS + hls.js, DASH + Shaka | Safari's MSE path |
| iPhone Safari | HLS + **Native (Safari)** | The most important iOS case |
| iPhone Safari | Open `http://<address>:8080/ch/default/master.m3u8` directly | Native fullscreen player, CC menu for subtitles |
| iPhone Safari | DASH + Shaka | Works only with ManagedMediaSource (iOS 17.1+); note the result |

Mac Chrome with hls.js / Shaka is already covered by the automated headless check. Android is out of the test scope (decided 2026-12-22): expected to work, fixed separately if it doesn't.

## Reporting back

For each row, a quick ✅ / ❌ per check is enough. For anything odd, add the lines from the page's log area (or a screenshot of the video).

Results of the 2026-12-22 run (iPhone + Mac Safari): `docs/manual-testing-results.md`.
