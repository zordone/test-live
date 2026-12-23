# Licenses

Test Live itself is MIT-licensed: see [LICENSE](../LICENSE).

What it bundles, and under which license. The full texts ship with the app, in
`Test Live.app/Contents/Resources/licenses/THIRD_PARTY_LICENSES.txt` (written by `scripts/licenses.ts` during
`yarn dist`), next to Electron's `LICENSE.electron.txt` and Chromium's `LICENSES.chromium.html`. The app's About panel
(**Test Live → About Test Live**) points there.

| Software | License | What for |
|---|---|---|
| [FFmpeg](https://ffmpeg.org) 9.1 (ffmpeg, ffprobe), static arm64 builds from [martin-riedl.de](https://ffmpeg.martin-riedl.de), with the ~30 libraries built into them | **GPL v3 or later** (built with `--enable-gpl --enable-version3`); the libraries under GPL, LGPL, BSD, MIT, Apache and similar licenses | Renders every segment. Bundled as separate programs in `Contents/Resources/vendor`, run as child processes. |
| [mkcert](https://github.com/FiloSottile/mkcert) 1.4.4 | BSD-3-Clause | The local CA and the HTTPS certificate. |
| [Electron](https://www.electronjs.org) (with Chromium and Node.js) | MIT, plus Chromium's licenses | The app itself. |
| [hls.js](https://github.com/video-dev/hls.js) 1.7.5 | Apache-2.0 | The preview, and the test page. |
| [Shaka Player](https://github.com/shaka-project/shaka-player) 4.16.60 | Apache-2.0 | The test page. |
| [dash.js](https://github.com/Dash-Industry-Forum/dash.js) 4.7.4 and 5.3.0 | BSD-3-Clause | The test page. |
| [React](https://react.dev) and React DOM | MIT | The UI. |
| [Lucide](https://lucide.dev) (`lucide-react`) | ISC | The UI's icons. |
| [uqr](https://github.com/unjs/uqr) | MIT | The QR codes. |
| [Manrope](https://github.com/googlefonts/manrope) | SIL Open Font License 1.1 | The UI's font. File, pin and license in `src/renderer/assets/fonts/`. |

Not shipped, but used to build: [Fredoka](https://github.com/hafontia/Fredoka-One) (SIL Open Font License 1.1) draws the
`.dmg` window's headline; only the picture ships. Its file and license are in `build/fonts/`.

## FFmpeg and the GPL

Test Live passes on FFmpeg and ffprobe unchanged, as the binaries their builder publishes, and runs them as separate
programs, so its own code stays MIT. Handing out the `.dmg` distributes GPL software, which means making its complete
source code available with it: FFmpeg, every library compiled into the binary, and the scripts that built it. A link to
ffmpeg.org isn't enough for that, and the builder doesn't publish source archives. So every
[GitHub Release](https://github.com/zordone/test-live/releases) carries it next to the `.dmg`, as
`test-live-<version>-ffmpeg-sources.tar`. It isn't in the git repo.

- **What's in it:** the original source package of FFmpeg and of each library at the version the build used, the build
  script ([git.martin-riedl.de](https://git.martin-riedl.de/ffmpeg/build-script), Apache-2.0) at the commit that made the
  build, the build's `versions.txt` (its configure line and library versions) and a README. About 300 MB.
- **Where the pins come from:** `scripts/ffmpeg-sources.ts` lists every file with its URL and SHA256, taken from that
  build script commit and `versions.txt`. Downloads are checked and cached in `vendor/ffmpeg-sources/`.
- **x264:** the build script builds x264's master branch, and the binary doesn't record which revision. x264's last
  commit (`0480cb05`, 2025-09-10) is older than the build (2026-11-20), so that's the one included.
- **License texts:** the libraries' own license files (from their source packages) are in
  `build/licenses/ffmpeg-libraries.txt`, which goes into `THIRD_PARTY_LICENSES.txt` with FFmpeg's GPL text. That notice
  also says where the source is: the release of that version.
- **Build tools** the script compiles along the way (cmake, nasm, ninja, pkg-config) aren't part of the binary and
  aren't included.

`yarn release` builds the archive and attaches it ([docs/app.md](app.md#releasing)). To build it alone:
`node scripts/ffmpeg-sources.ts archive <version>` (writes `out/release/`).

**Updating FFmpeg.** A new build in `scripts/fetch-binaries.ts` (`FFMPEG_BUILD`) makes the unit test of
`scripts/ffmpeg-sources.ts` fail until its sources match. For the new build: take the build script commit that made it
and its `versions.txt`, update `SOURCES_BUILD` and every entry in `SOURCES` (version, URL, SHA256, license files), and
check x264's revision against the build date again. Then `node scripts/ffmpeg-sources.ts licenses` rewrites
`build/licenses/ffmpeg-libraries.txt`.

## Keeping this list true

A new runtime dependency (anything under `dependencies` in `package.json`, all of which Vite bundles into the UI) goes
into `PACKAGES` in `scripts/licenses.ts`; its unit test fails until it does. Update this page with it.
