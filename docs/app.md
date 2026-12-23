# The app

The Electron app around the engine: the **Control room** UI (design: the canvas linked in `PLAN.md` §1), the main process that runs the engine, and the bridge between them. How the engine, the server and the URLs work: `docs/engine.md`.

## Layout

| Where | What |
|---|---|
| `src/main/index.ts` | Electron main: the window, the IPC handlers, the snapshot push, quitting. Sets the app name and `userData` (`~/Library/Application Support/Test Live`, shared with `yarn engine`). |
| `src/main/app-controller.ts` | `AppController`, Electron-free: the channels (presets), the app settings, and the `Engine`, `StreamServer` and `CertManager` (`<userData>/tls`), wired as `src/engine/cli.ts` wires them. Unit-tested with a real engine. |
| `src/preload/index.ts` | The only bridge: `window.testLive` (`TestLiveApi`). Built as CommonJS (`out/preload/index.cjs`): sandboxed preload scripts can't be ES modules. |
| `src/shared/ipc.ts` | The contract: `AppSnapshot` (what the UI sees) and `TestLiveApi` (what it can ask for). |
| `src/shared/format.ts`, `app-settings.ts` | UI text (summaries, the event log, URLs) and settings validation, unit-tested. |
| `src/renderer/` | React UI: `App.tsx` (Control room), `components/` (sidebar, channel detail, preview, live controls, stream URLs, channel card, channel settings sheet, app settings with the HTTPS section, device setup, QR dialog). Theme tokens in `assets/theme.css` (copied from the design canvas, Satoshi 400/500/700 in `assets/fonts/`), the rest in `styles.css`. Icons: Lucide. |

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

## Preview

hls.js 1.7.5 (the test page's pinned copy, bundled into the renderer) on the channel's `http://localhost:<port>` URL, muted, with `liveDurationInfinity: true`, no worker (the CSP allows no `blob:` scripts) and `capLevelToPlayerSize` (the small preview doesn't make the engine render 1080p). Every request carries `X-Test-Live-Preview`, so the window doesn't count as a player. A new player is created whenever `live.liveSince` changes: after **Go live again** players must reload (the ended playlist told them no more segments were coming), and the preview does it by itself once the new live stream is on air.

## Not yet (M4)

Presets and settings live in memory (the app starts with "Default" each time), Keep awake is stored but not acted on, closing the window quits the app, and FFmpeg / port / certificate problems show as a plain banner.

## Tests

- `yarn test`: `app-controller.test.ts` (live controls through the state machine, add/save/restart/stop/delete, settings and port moves), `src/shared/*.test.ts`, and render tests of the Control room and the settings sheet (`src/renderer/App.test.tsx`).
- `yarn test:smoke`: builds the app and drives it with Playwright for Electron (`tests/integration/app-smoke.ts`): start Default → program change → outage on/off → end → go live → add a channel with DVR on → start it → "Save and restart" with a changed setting, plus the preview playing (again after Go live), the preview not counting as a player, the network URL (fetched over the IP), the QR codes, the HTTPS button → App settings → Set up a device and back, the URLs following the HTTPS setting, and a relaunch that restores the window's place. It runs with a temporary `userData` (its own CA, never the keychain) and saves a screenshot of every screen to `out/screenshots/` (`--shots <dir>` to change). About 1.5 minutes.
