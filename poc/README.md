# Test Live: engine POC

A proof of concept of the **JIT live-stream engine** ("engine C" in `../BRAINSTORM.md`). It is a single local channel served as **HLS and DASH from the same CMAF segments**. Every segment is rendered on request with FFmpeg, as a pure function of (config, event log, segment number).

No dependencies: Node ≥ 24 runs the TypeScript directly (type stripping). FFmpeg 9.1 is expected at `/Users/zord/Development/ffmpeg/ffmpeg`; override it with `FFMPEG_PATH`.

## Run

```bash
cd poc
npm start                 # DVR on (30 min window), http://127.0.0.1:8080
npm run start:nodvr       # DVR off (60 s window)
```

- Test player: http://127.0.0.1:8080/player.html (hls.js / Shaka from the jsDelivr CDN, or native Safari HLS; controls for program change, outage on/off, end, go live again)
- HLS: http://127.0.0.1:8080/ch/default/master.m3u8
- DASH: http://127.0.0.1:8080/ch/default/manifest.mpd
- Controls: `curl -X POST http://127.0.0.1:8080/api/{program-change|outage|end|go-live}`
- State / render stats: `/api/state`, `/api/stats`; DASH clock: `/time`

Env: `PORT`, `DVR=off`, `EPOCH=<ISO>` (timeline origin; default UTC midnight of the start day), `FFMPEG_PATH`, `FONT_PATH`.

## Checks (with the server running)

```bash
npm run verify                          # manifests, init stability, tfdt/PTS continuity, audio, subtitles, 404/410, events
node scripts/browser-check.ts           # plays HLS/DASH in local headless Chrome with hls.js and Shaka
OUTAGE=1 node scripts/browser-check.ts  # + playback through a 20 s outage
```

`verify` triggers an outage and an end/go-live, so the playlist contains gaps for a while afterwards. Run the browser check later, or restart the server.

## Layout

- `src/config.ts`: the channel (6 s segments, 720p + 360p, 30 fps, 15 min programs, palette, subtitles)
- `src/timeline.ts`: deterministic timeline + event log (program change, outage toggle, end, go live)
- `src/render.ts`: FFmpeg video render + overlay, AAC loop audio, WebVTT / wvtt subtitles
- `src/mp4.ts`: tiny ISO-BMFF helpers (patch tfdt/mfhd, build audio and wvtt fragments, wvtt init)
- `src/manifests.ts`: HLS master/media playlists, DASH MPD
- `src/server.ts`: HTTP server, LRU cache, live-edge pre-render
- `scripts/`: verification and the headless-browser playback check

See `POC-REPORT.md` for findings and numbers.
