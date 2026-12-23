# Licenses

What Test Live bundles, and under which license. The full texts ship with the app, in
`Test Live.app/Contents/Resources/licenses/THIRD_PARTY_LICENSES.txt` (written by `scripts/licenses.ts` during
`yarn dist`), next to Electron's `LICENSE.electron.txt` and Chromium's `LICENSES.chromium.html`. The app's About panel
(**Test Live → About Test Live**) points there.

| Software | License | What for |
|---|---|---|
| [FFmpeg](https://ffmpeg.org) 9.1 (ffmpeg, ffprobe), static arm64 builds from [martin-riedl.de](https://ffmpeg.martin-riedl.de) | **GPL v3 or later** (built with `--enable-gpl --enable-version3`) | Renders every segment. Bundled as separate programs in `Contents/Resources/vendor`, run as child processes. |
| [mkcert](https://github.com/FiloSottile/mkcert) 1.4.4 | BSD-3-Clause | The local CA and the HTTPS certificate. |
| [Electron](https://www.electronjs.org) (with Chromium and Node.js) | MIT, plus Chromium's licenses | The app itself. |
| [hls.js](https://github.com/video-dev/hls.js) 1.7.5 | Apache-2.0 | The preview, and the test page. |
| [Shaka Player](https://github.com/shaka-project/shaka-player) 4.16.60 | Apache-2.0 | The test page. |
| [dash.js](https://github.com/Dash-Industry-Forum/dash.js) 4.7.4 and 5.3.0 | BSD-3-Clause | The test page. |
| [React](https://react.dev) and React DOM | MIT | The UI. |
| [Lucide](https://lucide.dev) (`lucide-react`) | ISC | The UI's icons. |
| [uqr](https://github.com/unjs/uqr) | MIT | The QR codes. |
| [Satoshi](https://www.fontshare.com/fonts/satoshi) by Indian Type Foundry (designed by Deni Anggara) | Fontshare's free font license (free for personal and commercial use; the font names ITF as its owner) | The UI's font. |

Not shipped, but used to build: [Fredoka](https://github.com/hafontia/Fredoka-One) (SIL Open Font License 1.1) draws the
`.dmg` window's headline; only the picture ships. Its file and license are in `build/fonts/`.

**FFmpeg and the GPL.** Test Live passes on FFmpeg unchanged, as the binaries its builder publishes. That's fine for use
within the company. Passing the `.dmg` on outside the company distributes GPL software, which means offering its
source code with it: FFmpeg's source
for release 9.1 is at https://ffmpeg.org/download.html, and the build scripts at https://ffmpeg.martin-riedl.de.

**Keeping this list true.** A new runtime dependency (anything under `dependencies` in `package.json`, all of which Vite
bundles into the UI) goes into `PACKAGES` in `scripts/licenses.ts`; its unit test fails until it does. Update this page
with it.
