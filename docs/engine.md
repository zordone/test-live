# Engine

The streaming engine (`src/engine/`): plain Node + FFmpeg, no Electron. It runs any number of channels at once and serves each as HLS and DASH from the same CMAF segments, rendered on request, over HTTP and HTTPS to this Mac and the network. This page covers running it, the server, the URLs, the control API, HTTPS and device setup, how it works inside, how players behave with these streams, the design decisions and the spec checks.

## Running it headless

`yarn engine` runs the engine and its stream server as the app will, without the UI:

```bash
yarn engine                  # the Default channel on HTTP 7357 + HTTPS 7358, reachable from the network
yarn engine --dvr            # DVR on (30 min window)
yarn engine --channels 2     # two channels: default, ch2
yarn engine --port 8000      # preferred HTTP port (--https-port for HTTPS); the next free one if taken
yarn engine --no-https       # HTTP only
yarn engine --trust-ca       # trust the local CA on this Mac (once; macOS asks for your password), then exit
yarn engine --untrust-ca     # remove that trust again, then exit
```

It prints the URLs for this Mac and for other devices (`<hostname>.local` and each IP), and whether this Mac trusts the CA. macOS may ask once to allow incoming connections for `node`: allow it, or phones can't connect. The CA and certificate live in `~/Library/Application Support/Test Live/tls/` (`--tls-dir` to change), the same folder the app uses.

`FFMPEG_PATH` / `FFPROBE_PATH` / `MKCERT_PATH` override the binaries from `vendor/`, `FONT_PATH` the overlay font (default Menlo).

## Server

`src/engine/server.ts` (`StreamServer`) puts the engine's request handler (`http.ts`) on two listeners:

- **Ports:** HTTP **7357**, HTTPS **7358**. When one is taken, the next free port is used (up to 20 tries; HTTPS never takes the HTTP port), and `server.ports` reports what was used. When all 20 are taken, `StreamServer.start` throws a `NoFreePortError` (with the range). A port counts as taken when anything listens on it on 127.0.0.1, 0.0.0.0, ::1 or `::`: on macOS a dual-stack bind succeeds next to a listener on one of the first three, and would then miss the traffic meant for it.
- **Dual stack:** both listen on `::` with IPv4 mapped in, not on `0.0.0.0`: iOS resolves `<hostname>.local` to the Mac's IPv6 link-local address. With a listener on `0.0.0.0` only, Safari on an iPhone waits, then fails with "the server stopped responding", while the IP URL works. Without IPv6 on the Mac they fall back to `0.0.0.0`.
- **Network changes:** every 5 s the server compares the Mac's name and IPv4 addresses with the last ones. On a change it renews the certificate (new SANs), swaps it into the running HTTPS listener and tells the app (`onNetworkChange`), whose URLs changed too. If the renewal fails, HTTPS runs on with the old certificate and `server.certError` says why (cleared by the next successful renewal).
- **Headers:** open CORS everywhere. Streams and API answers are `Cache-Control: no-store` (a channel restarted with other settings serves different bytes under the same URLs, and a 404 for a segment that doesn't exist yet must not stick). The test page's libraries are `no-cache` with an `ETag` (mostly answered with 304).
- **HTTPS failures** don't stop streaming: without a certificate (e.g. mkcert missing: "mkcert is missing: <path>") only HTTP runs, and `server.httpsError` says why.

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
| `/time` | UTCTiming (`http-xsdate`): the server's clock in ISO format. The MPD's UTCTiming URL uses the request's scheme and host (`https://…/time` on HTTPS: an `http://` URL there is blocked as mixed content, and dash.js then silently uses the device clock). Shaka never fetches it: with an explicit `SegmentTimeline` it takes the live edge from the timeline. |

Server-wide:

| URL | What |
|---|---|
| `/player.html` | the test page (below); `/` redirects to it |
| `/player/libs/<file>` | the player libraries the test page loads |
| `/channels.json` | the running channels (`id`, `name`, `status`): public and read-only, for the test page's channel picker |
| `/ca` | the local CA certificate (`rootCA.pem`, `application/x-x509-ca-cert`), **plain HTTP only** (404 over HTTPS): a device can't use HTTPS before it trusts the CA. Never the key. |

Segments answer **200** inside the window, **404** for the future (including the segment still being produced) and for segments that never existed (outages, ended periods), and **410** for segments that fell out of the window. Everything is `Cache-Control: no-store`, with open CORS.

## Control API

**This Mac only:** every `/api/…` request from an address other than loopback (127.0.0.0/8, ::1) gets **403**. Streams are open to the network; controlling them is not.

| Request | What |
|---|---|
| `POST /api/ch/<id>/program-change` | start the next program at the next boundary |
| `POST /api/ch/<id>/outage` | toggle: start an outage while live, end it during one |
| `POST /api/ch/<id>/end` | end the stream (closes an open outage first) |
| `POST /api/ch/<id>/go-live` | go live again after an end, with a new program |
| `GET /api/ch/<id>/state` | the channel's state (below) |
| `GET /api/channels` | the state of every running channel |
| `GET /api/stats` | render times per rendition, failed renders (`renderFailures`, `lastRenderFailure`), segment 404/410 counts, cache use |

Add `?at=<segment>` to a POST to schedule it at a chosen future boundary instead of the next one (e.g. an outage at a segment with `n mod 4 = 0`). A POST answers `200 {ok: true, events, state}`, or **409** `{ok: false, error, state}` when the state machine rejects it, with the reason (`"Outage start is not possible: the stream has ended"`).

The live controls follow a state machine (`src/shared/live-state.ts`): Live ⇄ Outage; Live or Outage → Ended (End closes an open outage); Ended → Live; Program change only while live. `state.status` is the status after every scheduled event (what the buttons act on), `state.onAir` what is on air right now, `state.allowedActions` the actions that apply. `state.players` counts distinct IP + user agent that fetched in the last 30 s; requests with an `X-Test-Live-Preview` header (the app's preview) don't count. `/api/stats` also counts `/time` requests per scheme (`requests.time`).

## HTTPS and device setup

`src/engine/certs.ts` (`CertManager`) drives the bundled mkcert:

- **CA:** created by mkcert on first use in `<tls dir>/ca` (mkcert's `CAROOT`), no password needed. Devices show it as **"mkcert `<user>@<hostname>`"**.
- **Server certificate:** for `localhost`, `127.0.0.1`, `::1`, `<hostname>.local` and the Mac's current IPv4 addresses (IPv6 is reached through the `.local` name; global IPv6 addresses rotate and would renew the certificate for nothing). Reused while it covers exactly those hosts, is signed by the current CA and has more than 30 days left; otherwise regenerated.
- **Trust on this Mac** (only when the user asks: `yarn engine --trust-ca`, or **Trust on this Mac** in the app's settings): `security add-trusted-cert -r trustRoot -k login.keychain-db`, so the CA is trusted **for this macOS user**, after one password prompt from macOS, with no admin rights. mkcert's own `-install` isn't used: it calls `sudo`, which needs a terminal, and writes to the System keychain. `--untrust-ca` removes the trust and the certificate. Both report the state only once macOS's trust daemon has applied it (it does so a moment after `security` returns; checked with `security verify-cert`, up to 5 s). The Mac only needs this for its own browsers; phones trust the CA themselves.
- **Trust on an iPhone** (verified on iOS 27.2.1): in Safari open `http://<hostname>.local:7357/ca` (or the IP) → *"This website is trying to download a configuration profile"* → **Allow** → Settings → *Profile Downloaded* → **Install** (passcode) → Settings → General → About → **Certificate Trust Settings** → turn on full trust for "mkcert `<user>@<hostname>`". Afterwards `https://…:7358/…` plays without warnings. To undo: Settings → General → VPN & Device Management → remove the profile.
- Tests never touch a keychain: they use a temporary directory, Node trusts the CA through `tls.setDefaultCACertificates` in the test process, and the test Chrome through `--ignore-certificate-errors-spki-list`.

## Test page

`/player.html` (source: `src/player/player.html`, a port of the POC's page) plays a channel with **hls.js 1.7.5**, **Shaka 4.16.60**, **dash.js 4.7.4 / 5.3.0** or the browser's native HLS. The libraries are pinned devDependencies served by the app (`src/engine/player-assets.ts`), so phones need no internet. Packaged, they go to `Resources/player/` (`electron-builder.yml`).

- **Pick** a channel (from `/channels.json`), format, player (and dash.js version), press **Load**; subtitles from the player's track list.
- **Switches** (apply on the next Load, kept in the URL): *hls.js: live duration Infinity* (`liveDurationInfinity: true`; hls.js's default `false` ends playback on Safari at ~1 in 4 outages) and *Shaka: prefetch (HLS)* (Shaka 4.16 then shows no subtitles; off by default here).
- **Live controls** (Program change, Outage on/off, End stream, Go live again) with the channel state, enabled per the state machine. They call the control API, so they only appear on this Mac; on other devices the page says the controls are on the Mac.
- **Log:** player errors and the media element events `ended`, `pause`, `waiting`, `stalled`, `playing` with `t` / `bufEnd` / `dur` (tells a stall from an end).
- **URL options** (also the automation hooks of the browser check): `ch=<id>`, `fmt=hls|dash`, `lib=hlsjs|shaka|dashjs|native`, `djsv=4|5`, `infinity=1`, `prefetch=1`, `sub=en|hu`, `autoplay=1`. `window.__report()` returns the player state for automation.

## How it works

**Timeline.** Segment *n* covers media time [*n*·*d*, (*n*+1)·*d*) seconds since the channel's epoch: UTC midnight of the day one hour before the channel started (so a 1 h DVR window always has full history). Everything about a segment is a pure function of (preset, event log, *n*). Live controls are written to the event log and take effect at the **first boundary not yet served**: the live edge segment is pre-rendered as soon as it starts, so a control lands 0–*d* seconds after the click, and players see it after their live delay.

**Programs** are 15 min and auto-advance. Before the first change they are the slots of the UTC day (Program 1–96), so DVR history before start-up looks like live. A program change starts program *N*+1 with a fresh 15 min.

**Video.** Each segment is one FFmpeg run (`libx264 ultrafast`, closed GOP, one IDR per segment) of a near-black background (color by program number) with the burned-in overlay: local clock with date and UTC, rendition label, `Program N  mm:ss / 15:00  Next HH:MM`, progress bar, optionally the segment number. Overlay text goes through text files, never into the filter graph. FFmpeg renders from t=0; the engine patches `tfdt` and `mfhd` afterwards (`-output_ts_offset` doesn't reach `tfdt` in fragmented MP4). Init segments are byte-stable and shared between channels with the same encode settings; codec strings are read from them.

**Audio** is AAC-LC stereo silence with a quiet beep at every program start (including auto-advance and Go live). At start-up the engine encodes once: a steady-state silence frame, and a beep chunk cut from a continuous encode of silence + beep + silence. Audio segment *n* holds the AAC frames whose start falls in segment *n*; each frame is the silence frame, or a chunk frame if it falls in a beep window. The chunk starts at the first audio frame of the program's first segment, and the beep one frame later (21–43 ms after the picture changes). With that one-frame margin the spliced audio decodes bit-identically to a continuous encode of the same signal (`audio.test.ts` compares the two). Without it, the beep's onset smears: its first frame needs MDCT overlap from the frame before, which is then a plain silence frame (3.6 dB SNR against the continuous encode). A late beep of 21–43 ms goes unnoticed (that takes ~125 ms), and one chunk serves every segment duration. 6 s at 48 kHz is 281.25 frames, so audio segments alternate between 281 and 282 frames and overhang the video end by 0–16 ms, depending on *n* mod 4, like any real encoder's output.

**Subtitles** (English, Magyar; never default): one cue per second, `[EN] 14:32:07 · Program 3`. HLS gets WebVTT segments with `X-TIMESTAMP-MAP` (the 33-bit MPEG-TS value wraps after ~26.5 h of media time, as in real streams); DASH gets `wvtt` in fMP4 from the engine's own box writer.

**Manifests.**
- HLS: fMP4 with `EXT-X-MAP`, `EXT-X-PROGRAM-DATE-TIME`, a sliding window. Missing segments are left out and the next one gets `EXT-X-DISCONTINUITY` + date-time; media sequence numbers stay stable across reloads. Program starts get `EXT-X-DATERANGE` (class `test-live.program`). `EXT-X-ENDLIST` after End.
- DASH: dynamic, one Period, an explicit `SegmentTimeline` per AdaptationSet with `$Time$` URLs; a gap is a jump in `S@t`. Program starts are Events in an `EventStream`. After End the MPD is final (no `minimumUpdatePeriod`, a `mediaPresentationDuration`), still `type="dynamic"` so Go live continues on the same URL. Players must reload after Go live either way.

**Cache and pre-render.** Rendered segments go into one LRU cache (300 MB, shared by all channels), with in-flight de-duplication. When a new segment starts, it is pre-rendered for every rendition a player fetched in the last 30 s, so players get cache hits. A DVR viewer's next segment is warmed as well. At most 4 FFmpeg renders run at once.

**Render cost.** Measured before the engine was built (`libx264 ultrafast`, the overlay, an M1 Pro, one render at a time after a warm-up):

| Rendition | fps | Segment | Render time | Of the segment | CPU while watched (one core) |
|---|---|---|---|---|---|
| 360p | 30 | 6 s | 68 ms | 1.1% | 1.5% |
| 720p | 30 | 6 s | 98 ms | 1.6% | 5.2% |
| 1080p | 30 | 6 s | 159 ms | 2.6% | 11.4% |
| 720p | 60 | 6 s | 157 ms | 2.6% | 10.2% |
| 1080p | 60 | 6 s | 254 ms | 4.2% | 22.4% |
| 1080p | 60 | 2 s | 120 ms | 6% | 21.9% |
| All four renditions at 60 fps, 2 s, in parallel | | | 182 ms | 9% | 44% |

Real time is never at risk. Players sit on the top rendition, so a watched Default channel (1080p30) costs ~11% of one core, 1080p60 ~22%, and nothing while nobody watches. `yarn test:integration` compares the FFmpeg CPU time per render with these numbers (at most 1.5×) and checks that a render takes under 10% of the segment's duration. Its wall times are higher, because the renders run in parallel there.

**FFmpeg and MP4 gotchas** (FFmpeg is pinned at 9.1: check these after an update):
- `drawtext`: the clock is `%{pts:hms24hh:OFFSET}` (`%{pts:hms:OFFSET:24HH}` gives 0-byte output), a literal `%` is an error, and expressions can't contain `:` (elapsed `mm:ss` is built from two `%{eif:…}`). So the text goes through files, and the filter graph through `-/filter_complex <file>` (`-filter_complex_script` is gone since FFmpeg 7).
- `-output_ts_offset` doesn't reach `tfdt` in fragmented MP4, hence rendering from t=0 and patching `tfdt` (as 64-bit v1), `mfhd` and the `trun` data offset.
- A byte-stable init needs `-movflags +frag_keyframe+empty_moov+default_base_moof+skip_trailer -use_editlist 0`.
- `ultrafast` gives Constrained Baseline H.264 (`avc1.42C0…`), with no B-frames, so no composition offsets either: codec strings are read from `avcC`.
- Encoding AAC per segment adds 1024 priming samples and an edit list to each one (gaps and clicks), hence the pre-encoded frames.
- FFmpeg can't demux `wvtt` from MP4, so the tests parse the subtitle boxes themselves.

## Player behavior

How common players react to these streams. Sources:
- `yarn test:integration`'s browser check (headless Chrome).
- Manual runs on an iPhone (iOS 27.2.1) and Mac Safari. The first ran on 2026-12-22 against an early prototype of the engine (the POC, which lives on in git history) over plain HTTP. The second ran on 2026-12-23 against the app over HTTPS: every row of `docs/manual-testing.md` passed.

The streams' signaling is valid and what real origins send, so these are behaviors of the players, worth knowing when testing a web client. Don't change the streams to hide them: a player that can't cope is a finding.

- **hls.js on Safari stops for good at ~1 in 4 outages** with its default `liveDurationInfinity: false`. Seen on Mac Safari and confirmed by aligned outages on both runs; Chrome is not affected.
  - **Why:** hls.js then sets the MediaSource duration to the playlist's end, which stops growing during an outage. 6 s of 48 kHz audio is 281.25 AAC frames, so the audio overhangs the video end by 0, 5, 11 or 16 ms, depending on the segment number mod 4, as with any real encoder.
  - **When it ends:** when the first missing segment is a multiple of 4, the buffered end equals the duration exactly, and Safari ends playback and stays paused. Otherwise the few ms keep it `waiting`, and it recovers.
  - **Evidence:** 10 of 10 outages matched this prediction. Played side by side, default hls.js stopped (`dur` = `bufEnd`), and `liveDurationInfinity: true` recovered.
  - **Our side:** the app's preview sets it to `true`, and so does the test page's switch. **Check the web client's hls.js config.** Headless Chrome doesn't end playback there, so only a manual Safari run catches it (`docs/manual-testing.md`, part D).
- **After End, then Go live again, every player must reload.** HLS `EXT-X-ENDLIST` and DASH's final MPD (no `minimumUpdatePeriod`) say no more segments will come, which is correct per spec. Play alone doesn't help:
  - hls.js restarts the old window from its start and retries its oldest segments, which now answer 410, in a loop.
  - Native players sit at the end.
  - The DVR window stays frozen while ended and moves on at Go live.
- **Live delay with 6 s segments:**
  - About 20 s behind the Mac's clock for native HLS (about 3 target durations), ~30 s for Shaka DASH (`suggestedPresentationDelay` 18 s, up to one segment of availability, and its buffer).
  - A control takes effect 0–6 s after the click (the next boundary not yet served), so a change shows after ~20–30 s.
  - Native Safari and Shaka don't catch up with live by default: every stall adds to the delay for good. On an iPhone Shaka drifted from 30 s to 70 s behind, so "the change didn't show up" can mean "the player is far behind".
- **Shaka + DASH outages:** Shaka stretches the segment before a `SegmentTimeline` hole over the hole, so its live delay grows by the outage length. It jumps the gap only once its seek range reaches the far side (about 55 s after a 30 s outage). Joining an *ended* stream, it plays it like a recording, from the start of the window.
- **Shaka 4.16 + HLS with segment prefetch** shows no subtitles: it fetches the first subtitle segment, never appends it and stops fetching subtitles. The test page turns prefetch off (`&prefetch=1` reproduces it).
- **Shaka + HLS joining with a gap near the live edge** (during an outage, or right after one) stalled without an error in the POC. In the app's checks it plays both cases (the browser check still lists them as known failures, which then don't reproduce), and after an outage while playing it recovers in about 25 s.
- **dash.js 5** sits at a `SegmentTimeline` hole at the live edge forever (an outage while playing, or joining during one), and stops at the hole when seeking back across a gap. dash.js 4 recovers after about 30 s (the POC waited only 24 s and saw it stuck). Both are reported as EXPECTED by the browser check.
- **Native Safari on macOS** recovers slowly from an outage (stopped for ~1:40 after a 40 s outage) and then plays further behind live. **Native iOS** shows no spinner during an outage: the picture just stops, then jumps to the current time.
- **macOS Safari's built-in controls** show no scrubber for live streams, native or MSE; the DVR works when seeking from code (`video.currentTime -= 600`). iOS shows a scrubber for the same stream.
- **Android** isn't tested: it's expected to work (the same MSE players as desktop Chrome), and the device setup steps for it come from Android's documentation.

## Design decisions

- **Segments are rendered just in time,** not by a continuous encoder per channel or from a looped asset with rewritten timestamps:
  - A channel costs nothing while nobody watches.
  - The full DVR window exists right after the start.
  - Everything is reproducible: segment *n* is a function of the preset, the event log and *n*.
  - The picture can show the real clock and program.
  - The manifests are written here; FFmpeg only encodes.
- **HLS and DASH always,** from the same CMAF (fMP4) segments, so there's no format setting. No MPEG-TS.
- **Outages are real gaps,** the only outage style: no slate. Two other signalings were tried in the POC and dropped:
  - HLS `EXT-X-GAP` stalled hls.js at start-up (`fragGap` at t=0) when the gap was near the live edge.
  - A new DASH Period per outage left Shaka retrying the first missing segment's 404 forever.
  - What is used instead is what most origins emit: `EXT-X-DISCONTINUITY`, and one Period with an explicit `SegmentTimeline` (`$Time$` URLs, because `$Number$` would have to stay continuous across the hole).
- **An ended MPD stays `type="dynamic"`** (see "Spec conformance": livesim2 turns static), so Go live continues on the same URL.
- **Programs are a fixed 15 min,** in epoch-aligned slots before the first change, so the DVR history looks like live.
- **Bitrates are declared, not real.** Near-black frames encode far below the declared `BANDWIDTH`, so players measure plenty of throughput and stay on the top rendition: these streams don't exercise ABR switching (by decision; the burned-in rendition label shows what plays).
- **Network:** streams are open to the network, live controls stay on this Mac. HTTPS is optional and off by default, because plain HTTP needs no setup on any device.
- **Not built (ideas for later):**
  - a "use in web app" snippet, a request log/inspector, auto-stopping idle channels
  - ads (SCTE-35 markers, simulated SSAI/CSAI), DRM (AES-128, ClearKey, then real DRM)
  - LL-HLS / LL-DASH (which needs HTTP/2, so HTTPS)
  - fault injection (HTTP errors, throttling), scripted scenarios, realistic bitrates for ABR testing
  - HEVC/HDR, multiple audio tracks, CEA-608, I-frame playlists and thumbnails (trick play)
  - Shaka 5 on the test page (next to 4.16), a CLI/CI mode, Developer ID signing and notarization, Intel and other platforms

## Spec conformance

Checked on 2026-12-23 with `yarn engine` (6 s segments, all four renditions). Run the checks again when the manifests or the MP4 writer change.

**DASH: the DASH-IF conformance tool** (v3.1.0, built locally in Docker, modules Global, IOP MPD, IOP Segments and CMAF Segments) on a live MPD, a live MPD with an outage gap, and an ended MPD with a gap and a program Event:
- The MPD is valid against the DASH 5th-edition schema (and 4th edition amd. 1), and Schematron finds nothing.
- The segments (init + the first 4 media segments of every rendition, audio and both subtitle tracks) pass: no analysis errors, independently accessible fragments, `trun` sizes and offsets match the samples, one media type per switching set, no `meta` or `udta` at file level.
- Two findings, both kept:
  - The **DASH 2nd-edition schema (DVB 2018)** rejects `<Label>` in an AdaptationSet: `Label` came with a later edition. Shaka needs it to name the subtitle tracks "English" / "Magyar" instead of "en (en)".
  - **CMAF 9.2.1 ("video tracks SHALL contain `trun` v1, or `elst` with `trun` v0")**. Our video `trun` is version 0 with no composition offsets: x264 `ultrafast` has no B-frames, so presentation time is decode time and there is nothing for an edit list to compensate. The tool applies this rule to every track, audio and text included.
- How to run it again:
  - **Fix the build:** in the tool's Dockerfile, pin the base image to `dunglas/frankenphp:1.13.3-php8.4-trixie` (the unpinned one moved to PHP 8.6, which its locked packages refuse).
  - **Reach the Mac:** inside colima the container reaches the Mac as `host.lima.internal`.
  - **Run the CLI twice** (`php artisan app:analyze-manifest <mpd url> "Global Module" "IOP MPD" "IOP Segments" "CMAF Segments"`). It only queues the segment downloads and doesn't wait for them: the first run queues them, the second, once `storage/sessions/CLI` has no `*.queued` files left, validates them.
  - **Use an ended stream:** its window stays frozen, while in a live one the oldest segments it fetches fall out of the window (410) before the queue gets to them.
  - **One track type per run:** the report keeps only the last representation's messages per check. Use trimmed copies of the MPD with one AdaptationSet each and a `<BaseURL>` inside it; the tool ignores an MPD-level `BaseURL`.

**DASH: timing compared with livesim2** (the DASH-IF live simulator, `segtimeline_1` MPDs from its public instance):
- **The same:**
  - An explicit `SegmentTimeline` with `$Time$`.
  - Audio `S@d` taken from the real AAC frame counts (livesim2: 95232/96256 at 48 kHz for 2 s; ours: 287744/288768 for 6 s).
  - Only finished segments listed: the last one ends 0 to *d* before `publishTime`.
  - The window keeps every segment still inside `timeShiftBufferDepth`.
  - `minimumUpdatePeriod` = segment duration, `Period start="PT0S"`, UTCTiming `http-xsdate`.
- **Different, by design:**
  - **Live:** we set `suggestedPresentationDelay` (3 segments) and leave out `maxSegmentDuration` (optional: it defaults to the longest segment in the MPD).
  - **At the end**, livesim2 switches to `type="static"`. We stay `dynamic`, drop `minimumUpdatePeriod` and set `mediaPresentationDuration`, so that Go live can continue on the same URL. Both ways mark a finished presentation, and players stop refreshing either way.

**HLS:** Apple's `mediastreamvalidator` (from the "HTTP Live Streaming Tools" download on developer.apple.com) wasn't installed on the Mac that ran these checks, so it hasn't been run. Instead, the playlists were reviewed against RFC 8216bis and Apple's HLS Authoring Specification:
- **Rounding:** every `EXTINF` (audio up to 6.016 s) rounds to `EXT-X-TARGETDURATION` or below.
- **Dates:** every playlist with `EXT-X-DATERANGE` also has `EXT-X-PROGRAM-DATE-TIME`.
- **Subtitles:** `X-TIMESTAMP-MAP` matches the segment's media time.
- **Master playlist:** `CODECS`, `RESOLUTION`, `FRAME-RATE`, `CHANNELS` and `EXT-X-INDEPENDENT-SEGMENTS` are present.
- **Expected findings from the validator:** no I-frame playlists (trick play is not built), and no `AVERAGE-BANDWIDTH` (a SHOULD). `BANDWIDTH` is the declared rendition bitrate plus audio, well above what the near-black picture actually needs.

## Tests

- `yarn test`: unit tests next to the code, including the timeline math, the state machine, both manifest formats, the MP4 boxes and the audio splice (the last two use FFmpeg from `vendor/`).
- `yarn test:integration`: a fresh engine with three channels at once on the real stream server (7357 / 7358 or the next free ports, a temporary CA). `server-check.ts` checks both schemes over 127.0.0.1, ::1, localhost, `<hostname>.local` and the LAN address, `/ca` (HTTP only), the 403 from the LAN address, the UTCTiming URL per scheme and the bundled libraries. Two channels are checked by `verify.ts` (port of the POC's verify: manifests, timing, audio, subtitles, status codes, every live control, outages at both alignments), one over HTTP and one over HTTPS. The third plays in headless Chrome over HTTPS with hls.js, Shaka (DASH and HLS) and dash.js 4/5 from the test page (`browser-check.ts`), with no internet (Chrome resolves no host names but the ones under test); it also opens the page via the LAN address, where the live controls must be hidden, and checks that dash.js fetched `/time` over HTTPS. Render times are compared with the measurements under "Render cost". Known player limitations ("Player behavior") are reported as **EXPECTED**. Needs Chrome.
  - Options: `--only verify|browser`; `--browser-scheme http`; `ONLY=basic|outage` (browser scenarios whose name contains one of the words), `PLAYERS=Shaka` (players whose name contains it), `CASE_TIMEOUT=<s>` per browser scenario (default 300). A full run takes about 10 minutes.
  - Each player gets its own Chrome window: Chrome defers media loading in background tabs, so in one window only the front tab would play.
  - After an outage the browser check waits up to 90 s for each player to play past the hole and allows the live delay to grow by the outage length. Shaka needs that: it stretches the segment before a SegmentTimeline hole over the hole, so its maximum segment duration, and with it its live delay, grows by the outage length, and it jumps the gap only once its seek range reaches the far side (about 55 s after a 30 s outage). Shaka + HLS recovers after about 25 s.
  - The test page turns Shaka's segment prefetch off for HLS: with it on, Shaka 4.16 fetches the first subtitle segment, never appends it and stops fetching subtitles (`&prefetch=1` on the page reproduces it).
