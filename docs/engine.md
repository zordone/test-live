# Engine

The streaming engine (`src/engine/`): plain Node + FFmpeg, no Electron. It runs any number of channels at once and serves each as HLS and DASH from the same CMAF segments, rendered on request. This page covers the URLs, the control API and how it works inside. Decisions and their reasons are in `PLAN.md` §2 and `BRAINSTORM.md`.

## Running it headless

```bash
yarn engine                  # the Default channel on http://127.0.0.1:7357 (this Mac only)
yarn engine --dvr            # DVR on (30 min window)
yarn engine --channels 2     # two channels: default, ch2
yarn engine --port 8000
```

`FFMPEG_PATH` / `FFPROBE_PATH` override the binaries from `vendor/`, `FONT_PATH` the overlay font (default Menlo). From M2 the app serves the same handler on its real listeners.

## URLs

Per channel (`<id>` is the channel's stable id; renaming a channel doesn't change it):

| URL | What |
|---|---|
| `/ch/<id>/master.m3u8` | HLS master playlist |
| `/ch/<id>/manifest.mpd` | DASH MPD |
| `/ch/<id>/<track>.m3u8` | HLS media playlist; `<track>` = a rendition (`1080p`, `720p`, `540p`, `360p`), `audio`, `sub_en`, `sub_hu` |
| `/ch/<id>/<track>/init.mp4` | init segment |
| `/ch/<id>/<track>/<n>.m4s` | media segment *n* (video, audio, and `wvtt` subtitles for DASH) |
| `/ch/<id>/sub_<lang>/<n>.vtt` | WebVTT subtitle segment (HLS) |
| `/ch/<id>/<track>/t<time>.m4s` | DASH `$Time$` URL: the same bytes as `<n>.m4s` (404 if `time` isn't a segment start) |
| `/time` | UTCTiming (`http-xsdate`): the server's clock in ISO format |

Segments answer **200** inside the window, **404** for the future (including the segment still being produced) and for segments that never existed (outages, ended periods), and **410** for segments that fell out of the window. Everything is `Cache-Control: no-store`, with open CORS.

## Control API

| Request | What |
|---|---|
| `POST /api/ch/<id>/program-change` | start the next program at the next boundary |
| `POST /api/ch/<id>/outage` | toggle: start an outage while live, end it during one |
| `POST /api/ch/<id>/end` | end the stream (closes an open outage first) |
| `POST /api/ch/<id>/go-live` | go live again after an end, with a new program |
| `GET /api/ch/<id>/state` | the channel's state (below) |
| `GET /api/channels` | the state of every running channel |
| `GET /api/stats` | render times per rendition, segment 404/410 counts, cache use |

Add `?at=<segment>` to a POST to schedule it at a chosen future boundary instead of the next one (e.g. an outage at a segment with `n mod 4 = 0`). A POST answers `200 {ok: true, events, state}`, or **409** `{ok: false, error, state}` when the state machine rejects it, with the reason (`"Outage start is not possible: the stream has ended"`).

The live controls follow a state machine (`src/shared/live-state.ts`): Live ⇄ Outage; Live or Outage → Ended (End closes an open outage); Ended → Live; Program change only while live. `state.status` is the status after every scheduled event (what the buttons act on), `state.onAir` what is on air right now, `state.allowedActions` the actions that apply. `state.players` counts distinct IP + user agent that fetched in the last 30 s; requests with an `X-Test-Live-Preview` header (the app's preview) don't count.

## How it works

**Timeline.** Segment *n* covers media time [*n*·*d*, (*n*+1)·*d*) seconds since the channel's epoch: UTC midnight of the day one hour before the channel started (so a 1 h DVR window always has full history). Everything about a segment is a pure function of (preset, event log, *n*). Live controls are written to the event log and take effect at the **first boundary not yet served**: the live edge segment is pre-rendered as soon as it starts, so a control lands 0–*d* seconds after the click, and players see it after their live delay.

**Programs** are 15 min and auto-advance. Before the first change they are the slots of the UTC day (Program 1–96), so DVR history before start-up looks like live. A program change starts program *N*+1 with a fresh 15 min.

**Video.** Each segment is one FFmpeg run (`libx264 ultrafast`, closed GOP, one IDR per segment) of a near-black background (colour by program number) with the burned-in overlay: local clock with date and UTC, rendition label, `Program N  mm:ss / 15:00  Next HH:MM`, progress bar, optionally the segment number. Overlay text goes through text files, never into the filter graph. FFmpeg renders from t=0; the engine patches `tfdt` and `mfhd` afterwards (`-output_ts_offset` doesn't reach `tfdt` in fragmented MP4). Init segments are byte-stable and shared between channels with the same encode settings; codec strings are read from them.

**Audio** is AAC-LC stereo silence with a quiet beep at every program start (including auto-advance and Go live). At start-up the engine encodes once: a steady-state silence frame, and a beep chunk cut from a continuous encode of silence + beep + silence. Audio segment *n* holds the AAC frames whose start falls in segment *n*; each frame is the silence frame, or a chunk frame if it falls in a beep window. The chunk starts at the first audio frame of the program's first segment, and the beep one frame later (21–43 ms after the picture changes). With that one-frame margin the spliced audio decodes bit-identically to a continuous encode (`audio.test.ts`; `docs/spikes.md` §2). 6 s at 48 kHz is 281.25 frames, so audio segments alternate between 281 and 282 frames and overhang the video end by 0–16 ms, depending on *n* mod 4, like any real encoder's output.

**Subtitles** (English, Magyar; never default): one cue per second, `[EN] 14:32:07 · Program 3`. HLS gets WebVTT segments with `X-TIMESTAMP-MAP` (the 33-bit MPEG-TS value wraps after ~26.5 h of media time, as in real streams); DASH gets `wvtt` in fMP4 from the engine's own box writer.

**Manifests.**
- HLS: fMP4 with `EXT-X-MAP`, `EXT-X-PROGRAM-DATE-TIME`, a sliding window. Missing segments are left out and the next one gets `EXT-X-DISCONTINUITY` + date-time; media sequence numbers stay stable across reloads. Program starts get `EXT-X-DATERANGE` (class `com.leyra.test-live.program`). `EXT-X-ENDLIST` after End.
- DASH: dynamic, one Period, an explicit `SegmentTimeline` per AdaptationSet with `$Time$` URLs; a gap is a jump in `S@t`. Program starts are Events in an `EventStream`. After End the MPD is final (no `minimumUpdatePeriod`, a `mediaPresentationDuration`), still `type="dynamic"` so Go live continues on the same URL. Players must reload after Go live either way.

**Cache and pre-render.** Rendered segments go into one LRU cache (300 MB, shared by all channels), with in-flight de-duplication. When a new segment starts, it is pre-rendered for every rendition a player fetched in the last 30 s, so players get cache hits. A DVR viewer's next segment is warmed as well. At most 4 FFmpeg renders run at once.

## Tests

- `yarn test`: unit tests next to the code, including the timeline math, the state machine, both manifest formats, the MP4 boxes and the audio splice (the last two use FFmpeg from `vendor/`).
- `yarn test:integration`: a fresh engine with three channels at once. Two are checked over HTTP by `tests/integration/verify.ts` (port of the POC's verify: manifests, timing, audio, subtitles, status codes, every live control, outages at both alignments). The third plays in headless Chrome with hls.js, Shaka (DASH and HLS) and dash.js 4/5 (`browser-check.ts`). Render times are compared with `docs/spikes.md` §3. Known player limitations from the POC are reported as **EXPECTED**. Needs Chrome, and internet for the player libraries (pinned on jsDelivr) until M2 bundles them.
  - Options: `--only verify|browser`; `ONLY=basic|outage` (browser scenarios whose name contains one of the words), `PLAYERS=Shaka` (players whose name contains it), `CASE_TIMEOUT=<s>` per browser scenario (default 300). A full run takes about 10 minutes.
  - Each player gets its own Chrome window: Chrome defers media loading in background tabs, so in one window only the front tab would play.
  - After an outage the browser check waits up to 90 s for each player to play past the hole and allows the live delay to grow by the outage length. Shaka needs that: it stretches the segment before a SegmentTimeline hole over the hole, so its maximum segment duration, and with it its live delay, grows by the outage length, and it jumps the gap only once its seek range reaches the far side (about 55 s after a 30 s outage). Shaka + HLS recovers after about 25 s.
  - The test page turns Shaka's segment prefetch off for HLS: with it on, Shaka 4.16 fetches the first subtitle segment, never appends it and stops fetching subtitles (`&prefetch=1` on the page reproduces it).
