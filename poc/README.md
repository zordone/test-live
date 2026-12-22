# Test Live: engine POC

A proof of concept of the **JIT live-stream engine** ("engine C" in `../BRAINSTORM.md`). It is a single local channel served as **HLS and DASH from the same CMAF segments**. Every segment is rendered on request with FFmpeg, as a pure function of (config, event log, segment number).

No dependencies: Node ≥ 24 runs the TypeScript directly (type stripping). FFmpeg 9.1 is expected at `/Users/zord/Development/ffmpeg/ffmpeg`; override it with `FFMPEG_PATH`.

## Run

```bash
cd poc
yarn start          # DVR on (30 min window), http://127.0.0.1:8080
yarn start:nodvr    # DVR off (60 s window)
yarn start:lan      # listen on all interfaces (HOST=0.0.0.0) for phones/tablets on the same network
```

- Test player: http://127.0.0.1:8080/player.html (hls.js / Shaka / dash.js from the jsDelivr CDN, or native Safari HLS; controls for program change, outage on/off, end, go live again; the log shows player errors and media element events; URL options `?fmt=hls|dash&lib=hlsjs|shaka|dashjs|native`, `&infinity=1` for hls.js `liveDurationInfinity`, `&djsv=5` for dash.js 5)
- HLS: http://127.0.0.1:8080/ch/default/master.m3u8
- DASH: http://127.0.0.1:8080/ch/default/manifest.mpd
- Controls: `curl -X POST http://127.0.0.1:8080/api/{program-change|outage|end|go-live}`
- State / render stats: `/api/state`, `/api/stats`; DASH clock: `/time`

### On a phone (LAN)

`yarn start:lan` prints extra URLs: `http://<hostname>.local:8080/…` and `http://<en0 IP>:8080/…`. Open the player URL on the phone; it must be on the same Wi-Fi.
- iPhone/iPad: Safari → player → Format HLS, Player **Native (Safari)** (or hls.js/Shaka). Or paste the HLS URL into Safari directly.
- Android: Chrome → player → hls.js (HLS) or Shaka / dash.js (DASH).
- The phone needs internet for the player libraries (CDN). Manifests use relative URLs; the DASH UTCTiming URL follows the request's Host header, so they work under any hostname/IP.
- macOS may ask to allow incoming connections for `node` the first time: allow it. `.local` names sometimes fail on Android; use the IP then.
- While running this way **anyone on that network** can reach the stream and the control API (no auth). Stop it when done.

Env: `HOST` (default `127.0.0.1`; `0.0.0.0` = LAN), `PORT`, `DVR=off`, `HLS_GAPS=gap` (list missing segments with EXT-X-GAP instead of leaving them out behind EXT-X-DISCONTINUITY), `DASH_GAPS=periods` (a Period per continuous run instead of one Period with SegmentTimeline gaps) — both only for comparison, `EPOCH=<ISO>` (timeline origin; default UTC midnight of the start day), `FFMPEG_PATH`, `FONT_PATH`.

## Checks (with the server running)

```bash
yarn verify                          # manifests, init stability, tfdt/PTS continuity, audio, subtitles, 404/410, events
yarn browser-check                   # all scenarios in local headless Chrome (hls.js, Shaka, dash.js 4/5), ~20 min; CASE_TIMEOUT=<s> per scenario (default 180)
node scripts/browser-check.ts basic     # each player plays live with subtitles
node scripts/browser-check.ts outage    # outage starts mid-playback, then ends → player must return to live
node scripts/browser-check.ts join      # join during an outage; join with a gap at the live edge; DVR seek across a gap
ONLY=Shaka node scripts/browser-check.ts outage   # filter cases by name
```

`verify` expects a freshly started server (no gaps in the window yet; run it with the same `HLS_GAPS` as the server). It triggers an outage and an end/go-live, so the playlist contains gaps for a while afterwards. Run the browser check later, or restart the server.

## Manual test checklist (phones, Safari, by eye/ear)

Start with `yarn start:lan`, open the printed `…/player.html` URL on each device. For each device/player: Load, wait ~20 s, then:

1. **Plays live**: video moves, clock overlay matches the Mac's clock within ~20–30 s (the live delay), 720p/360p label visible.
2. **Subtitles**: pick English, then Magyar → `[EN] hh:mm:ss · Program N` / `[HU] …` cues, one per second, in sync with the burned-in clock.
3. **Audio**: unmute → short quiet beep every 4 s, on the burned-in clock's multiples of 4 s (A/V sync by ear).
4. **Program change**: press it → within ~6–12 s background colour changes, `Program N+1  00:00 / 15:00`, progress bar restarts.
5. **Outage on** while playing → picture freezes/buffers after the buffer runs out (no crash). **Outage off** after ~30 s → playback resumes near live by itself (may need ~10–20 s). Note what the player shows during the outage.
6. **DVR** (default 30 min): seek back a few minutes, also across the outage you made → plays across the gap; "go to live" works.
7. **End stream** → playback ends at the edge (HLS: ENDLIST). **Go live again** → reload the player; new program, plays.
8. **Join during an outage**: Outage on, then Load → waits; Outage off → starts by itself.

Devices/players: macOS Safari (Native HLS), iPhone Safari (Native HLS first; hls.js/Shaka also run on iOS 17.1+ via ManagedMediaSource), Android Chrome (hls.js, Shaka DASH, dash.js). Optional: ABR — throttle with Network Link Conditioner / Chrome DevTools and watch 720p ↔ 360p.

## Layout

- `src/config.ts`: the channel (6 s segments, 720p + 360p, 30 fps, 15 min programs, palette, subtitles)
- `src/timeline.ts`: deterministic timeline + event log (program change, outage toggle, end, go live)
- `src/render.ts`: FFmpeg video render + overlay, AAC loop audio, WebVTT / wvtt subtitles
- `src/mp4.ts`: tiny ISO-BMFF helpers (patch tfdt/mfhd, build audio and wvtt fragments, wvtt init)
- `src/manifests.ts`: HLS master/media playlists, DASH MPD (single Period, SegmentTemplate + SegmentTimeline, `$Time$` URLs that alias the shared segment files)
- `src/server.ts`: HTTP server, LRU cache, live-edge pre-render
- `scripts/`: verification and the headless-browser playback check

See `POC-REPORT.md` for findings and numbers.
