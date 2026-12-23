# The app

The Electron app around the engine: the **Control room** UI (design: the canvas at https://claude.ai/artifact/UX25YTRCBDgZ2ARFeediYD, artboards *Control room*, *Channel settings* and *App settings*), the main process that runs the engine, and the bridge between them. How the engine, the server and the URLs work: `docs/engine.md`.

## Layout

| Where | What |
|---|---|
| `src/main/index.ts` | Electron main: the window, the IPC handlers, the snapshot push, loading and saving the channels and settings, the power save blocker, window close and quitting. Sets the app name and `userData` (`~/Library/Application Support/Test Live`, shared with `yarn engine`). |
| `src/main/app-controller.ts` | `AppController`, Electron-free: the channels (presets), the app settings, Keep awake, the problems the UI shows, and the `Engine`, `StreamServer` and `CertManager` (`<userData>/tls`), wired as `src/engine/cli.ts` wires them. Unit-tested with a real engine. |
| `src/main/store.ts`, `keep-awake.ts`, `quit.ts`, `window-state.ts` | Electron-free and unit-tested: `settings.json` (load, validate, save), the Keep awake decision (injected clock), the ⌘Q question, the window's place. |
| `src/preload/index.ts` | The only bridge: `window.testLive` (`TestLiveApi`). Built as CommonJS (`out/preload/index.cjs`): sandboxed preload scripts can't be ES modules. |
| `src/shared/ipc.ts` | The contract: `AppSnapshot` (what the UI sees) and `TestLiveApi` (what it can ask for). |
| `src/shared/format.ts`, `app-settings.ts` | UI text (summaries, the event log, URLs) and settings validation, unit-tested. |
| `src/renderer/` | React UI: `App.tsx` (Control room), `components/` (sidebar, channel detail, preview, live controls, stream URLs, channel card, channel settings sheet, app settings with the HTTPS section, device setup, QR dialog). Theme tokens in `assets/theme.css` (copied from the design canvas; the font is Manrope, in `assets/fonts/`), the rest in `styles.css`. Icons: Lucide; the app's own logo is `assets/logo.svg`. |
| `build/` | electron-builder's resources: `icon.icns` (the app icon, on the macOS icon grid), `icon.png` (its 1024 px source, the Dock icon in dev), `licenses/` (license texts that no package brings, e.g. mkcert's), `dmg-background.svg` (the `.dmg` window's picture), `fonts/` (Fredoka, for that picture only; source and SHA256 in its README). |

## How the UI gets its state

Main pushes an `AppSnapshot` after every change and once a second (timers, players, the live edge). The UI never polls the HTTP API: it calls `window.testLive.*`, and main validates every argument (presets with `validatePreset`, actions against the state machine) and only answers IPC from the app's own page. Live-control buttons are enabled from `live.allowedActions` (the engine's state machine); a rejection's reason is shown under them.

- **Badge and controls** follow `live.status` (after scheduled events, so a click shows at once); the outage timer counts from the boundary where the outage took effect (`live.outageSince`).
- **Event log:** start/stop lines from the controller plus the channel's timeline events (`timelineLog`), newest first, the last 3.
- **Saved vs running settings:** a running channel keeps the preset it started with (`runningPreset`). The sheet saves (new or off-air channel, or a rename, which a running channel takes at once) or, when a live channel's stream settings changed, "Save and restart".
- **Network URLs:** the Mac's IP (`deviceHost`); this Mac: `localhost`.
- **HTTPS:** one app setting (`settings.https`, off by default) for every stream URL, local and network; the preview stays on plain HTTP. It is switched only in App settings' HTTPS section, which also holds Trust on this Mac and Set up a device. The Stream URLs card shows it as an "HTTPS on/off" button that opens App settings scrolled there; the QR codes follow it.
- **Window:** hidden title bar (traffic lights over the sidebar's top strip, `--titlebar-h`); size and place saved to `<userData>/window-state.json` and restored when still on a screen (`src/main/window-state.ts`).
- **Controls:** one per kind of choice, in `components/Controls.tsx` (segmented, toggle chip, range); the shape rules are at the top of `styles.css`.
- **Ports:** changing a port in App settings moves the listeners at once; running channels go on (players need the new URLs).

## Lifecycle

- **Channels and settings** live in `<userData>/settings.json` (`{ version: 1, channels, settings }`, `src/main/store.ts`). Main loads it at launch and hands it to the controller; the controller calls `onStateChange` after a save, delete or settings change (not on live events), and main writes the file atomically (a temporary file, then rename). The file is untrusted: every channel goes through `validatePreset` and every setting through `applySettingsPatch` on its own; what fails is skipped and logged. A file that isn't JSON is kept as `settings.json.damaged` and the app starts with the defaults. No file = the first run: the **Default** channel. An empty channel list stays empty (every channel was deleted).
- **Nothing starts by itself:** which channels ran is never stored.
- **Closing the window** keeps the app, and its streams, running in the Dock (`window-all-closed` does nothing); the Dock icon (`activate`) reopens the window at its saved place. Snapshots are only pushed while a window exists.
- **⌘Q** (or Quit in the Dock) asks first when channels are running ("“Default” is running. Quitting stops it, and players lose the stream.", Quit / Cancel, a sheet on the window when there is one). Quit stops every channel and the server (`will-quit` → `controller.close()`), then exits. A system shutdown or logout (`powerMonitor` `shutdown`) quits without asking.
- **Keep Mac awake** (`src/main/keep-awake.ts`, applied as `powerSaveBlocker.start('prevent-app-suspension')`, which macOS lists in `pmset -g assertions` as a `NoIdleSleepAssertion` named "Electron"):
  - *Off:* never.
  - *While a channel is live:* while any channel runs (live, in an outage or ended: it still serves its stream).
  - *While players are watching* (default): while channels run and a player fetched in the last 30 s (the preview doesn't count), and for 30 min after the last player, or after the start when no player came. Then the Mac may sleep. Stopping every channel lets it sleep at once.
  - The controller looks once a second (players come and go without an event) and on every change; App settings shows "Keeping your Mac awake now." or "Your Mac can sleep now." under the options. `TEST_LIVE_KEEP_AWAKE_IDLE_MS` shortens the 30 min (the smoke test uses 6 s).
- **Sleep and wake:** the engine is wall-clock based, so after a wake the streams go on at the current time (expected).

## Error states

Each one says what failed and what to do, where it is noticed:

| Problem | Where | What it says |
|---|---|---|
| FFmpeg missing | A red banner at the top of the detail pane (`ProblemBanner`), whichever channel is selected; Start is off. | "FFmpeg is missing": where it looked, and "Reinstall Test Live from its .dmg" (packaged) or "Run `yarn fetch-binaries`" (dev; "FFMPEG_PATH is set: check it" when it is). **Try again** re-runs the start-up. |
| FFmpeg fails at start-up | The same banner. | "FFmpeg doesn't work": its last error line (e.g. "Killed: 9"), and the same hint. |
| FFmpeg fails while a channel runs | The channel's red banner under its header, for 30 s after the last failure. | "Segments fail to render, so players get errors. FFmpeg: <last error line>". |
| A port taken | The Stream URLs card, in amber. App settings' port status too. | "Port 7357 is taken, so these URLs use 7359." (for the scheme the URLs use). |
| No free port (20 tried) | The banner, with **App settings** and **Try again**. | "No free port: Ports 7357 to 7376 are all taken, so the streams can't be served." |
| No HTTPS certificate (mkcert missing or failing) with HTTPS on | The Stream URLs card in amber ("HTTPS isn't working, so these URLs use plain HTTP."), and App settings' HTTPS section in red, with the reason and **Try again**. | e.g. "HTTPS isn't working: Could not create the HTTPS certificate: mkcert is missing: <path>". |
| Certificate not renewed after a network change | The Stream URLs card ("The HTTPS certificate doesn't cover the Mac's new address yet.") and App settings' HTTPS section, with **Try again**. | The reason; devices on the new address get a warning until it works. |

**Try again** (`window.testLive.retry()`) re-runs whatever failed: the whole start-up when FFmpeg failed, else the listeners and the certificate on the same ports (running channels go on).

## Preview

hls.js 1.7.5 (the test page's pinned copy, bundled into the renderer) on the channel's `http://localhost:<port>` URL, muted, with `liveDurationInfinity: true`, no worker (the CSP allows no `blob:` scripts) and `capLevelToPlayerSize` (the small preview doesn't make the engine render 1080p). Every request carries `X-Test-Live-Preview`, so the window doesn't count as a player. A new player is created whenever `live.liveSince` changes: after **Go live again** players must reload (the ended playlist told them no more segments were coming), and the preview does it by itself once the new live stream is on air.

## Building from source

Needs Node 24+ and Yarn 4 (`corepack enable`), on an Apple Silicon Mac.

```bash
yarn install         # also fetches FFmpeg, ffprobe and mkcert into vendor/ (pinned, SHA256-checked)
yarn dev             # the app with hot reload
yarn dist            # dist/Test-Live-<version>-arm64.dmg (and dist/mac-arm64/Test Live.app)
yarn test:smoke:dist # the smoke test on that packaged app
yarn record-demo     # re-records docs/demo.gif and docs/demo.mp4 from the packaged app
```

**`yarn dist`** builds the app (electron-vite), writes the third-party licenses (`scripts/licenses.ts` → `out/licenses`), renders the `.dmg` window's background (`scripts/dmg-background.ts` → `out/dmg`) and packages it with electron-builder (`electron-builder.yml`):

- Only `out/main`, `out/preload` and `out/renderer` go into `app.asar`: Vite bundles every dependency. `Contents/Resources` also gets `vendor/` (FFmpeg, ffprobe, mkcert), `player/` (the test page and its libraries, the layout `packagedPlayerAssets` expects) and `licenses/`.
- Nothing new is downloaded unchecked: Electron comes from `@electron/get`'s cache (`~/Library/Caches/electron`, the copy `yarn install` fetched, checksum-verified), and the `dmgbuild` tool electron-builder fetches the first time is pinned by SHA256 inside `dmg-builder`.
- **Signing:** ad-hoc (`identity: "-"`), because there is no Apple Developer ID yet. Apple Silicon only runs signed code, so an unsigned app wouldn't start at all; ad-hoc signed, Gatekeeper stops it once on each Mac that downloaded it: the README's Install step 3 and the `.dmg` window send people to **Open Anyway** in System Settings (right-click → Open no longer gets past it on macOS 15 and later). Only a downloaded copy is stopped: browsers, chat and mail apps mark what they download with a quarantine flag, and macOS checks only flagged apps, so a `.dmg` built on the same Mac opens without the step (test the step with a downloaded copy). Checked on macOS 26 with a downloaded `.dmg` (quarantine flag set): the first launch was blocked and Open Anyway let it run. The nested binaries (FFmpeg, mkcert) are re-signed ad hoc with the bundle. With a Developer ID: set it as `mac.identity`, turn on the hardened runtime and add notarization.
- **The `.dmg` window** (540 × 380): `build/dmg-background.svg`, rendered at 1× and 2× by `scripts/dmg-background.ts` (Electron's Chromium in a hidden window, with the app's Manrope and `build/fonts/Fredoka.ttf`; electron-builder joins the two into one Retina TIFF). A night sky over a rolling hill, "Drag me into your Applications folder", an arrow from the app to the folder, and the first-launch step. The icon positions in `electron-builder.yml` (y 165) stand the icons on the hill, against the dark sky; Finder writes their labels black in light mode and white in dark mode, and they fall on the hill, whose middle-tone green keeps both readable. Finder's status bar covers the bottom ~30 pt. It was designed on the design concepts canvas (".dmg window", option B): change both together.
- The app id is `io.github.zordone.test-live`. The firewall's "accept incoming connections?" answer belongs to the signature, so macOS may ask again after an update. In both install tests (a local build and a downloaded one) macOS didn't ask at all, and the iPhone played the stream.

**The demo** (`scripts/record-demo.ts`): Playwright for Electron drives the packaged app with a fresh, temporary `userData` (the first-run Default, its own CA). It draws a cursor with a click ripple, the captions and the window's traffic lights into the page, since the real ones aren't captured. It records the page through Chromium's screencast (frames with timestamps), and plays the waits for the stream 12× faster (going live, a change crossing the preview's live delay). FFmpeg then makes `docs/demo.mp4` (H.264, full resolution) and `docs/demo.gif` (960 px, 15 fps, a 128-color palette; the script fails if it is over 8 MB). It takes about 2 minutes. Change the story in `record()`. `--keep-frames` keeps the raw frames. It refuses to start while port 7357 or 7358 is taken (usually another Test Live running), which would put a "port is taken" notice in the clip.

## Releasing

Bump `version` in `package.json`, commit, then `yarn release` (`scripts/release.ts`). Once: `gh auth login` (for the release itself), and an `origin` remote with the SSH address of the repo in `package.json`'s `homepage` (`git@github.com:zordone/test-live.git`): git pushes with your SSH key, not with `gh`'s login. It takes about 10 minutes:

1. **Preflight:** on `main` with nothing uncommitted, `origin` is that repo, `gh` is logged in, `origin/main` has nothing `main` lacks, and neither the tag `v<version>` nor its release exists.
2. **FFmpeg's source code** for the GPL: `out/release/test-live-<version>-ffmpeg-sources.tar`, from the pinned and checked downloads cached in `vendor/ffmpeg-sources/` (about 300 MB, the first time). What's in it and why: [Licenses](licenses.md#ffmpeg-and-the-gpl).
3. **Checks and a new `.dmg`:** `yarn lint`, `yarn typecheck`, `yarn test`, then `yarn dist` from an emptied `dist/` and `yarn test:smoke:dist` on that app. The integration suite (11 minutes) isn't part of it: run it before, when the engine changed.
4. **`SHA256SUMS.txt` and the release notes** (`out/release/notes.md`): install steps, the commits since the last tag, where FFmpeg's source is, and the checksums.
5. **Asks before anything goes public.** On a yes: an annotated tag `v<version>` on the checked commit, one atomic push of `main` and the tag, and `gh release create` with the `.dmg`, the sources and the checksums. If that last step fails, it prints the command to finish it.

`yarn release --dry-run` does everything up to the question and stops; `--draft` creates the release as a draft, to look at and publish on GitHub.

## Tests

- `yarn test`: `app-controller.test.ts` (live controls through the state machine, add/save/restart/stop/delete, settings and port moves, what gets saved, Keep awake through a fake blocker, and each problem: FFmpeg missing, failing at start-up and while rendering, no free port, Try again), `store.test.ts`, `keep-awake.test.ts`, `quit.test.ts`, `src/shared/*.test.ts`, and render tests of the Control room, the settings sheet, the problem banner and notices (`src/renderer/App.test.tsx`).
- `yarn test:smoke`: builds the app and drives it with Playwright for Electron (`tests/integration/app-smoke.ts`): start Default → program change → outage on/off → end → go live → add a channel with DVR on → start it → "Save and restart" with a changed setting, plus the preview playing (again after Go live), the preview not counting as a player, the network URL (fetched over the IP), the QR codes, the HTTPS button → App settings → Set up a device and back, the URLs following the HTTPS setting, then the lifecycle: closing the window (the stream keeps serving) and reopening it from the Dock, ⌘Q with a channel running (Cancel keeps it, Quit stops it and the server), and a relaunch that restores the window's place, the channels and the settings, all off air. Keep awake in all three modes is checked with `pmset -g assertions` (the "no players" time shortened to 6 s), and each error state in its own app: FFmpeg missing (`TEST_LIVE_VENDOR_DIR` without it), a taken port plus no mkcert, and no free port at all (the test holds 20 ports, then frees them and clicks Try again). It runs with temporary `userData` folders (their own CA, never the keychain) and saves a screenshot of every screen to `out/screenshots/` (`--shots <dir>` to change). About 3 minutes.
- `yarn test:smoke:dist`: the same checks on the packaged app (`--app "dist/mac-arm64/Test Live.app"`; screenshots in `out/screenshots-dist/`). The FFmpeg check then expects the packaged hint ("Reinstall Test Live from its .dmg").
