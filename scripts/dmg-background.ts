// Renders the .dmg window's background, build/dmg-background.svg, to out/dmg/background.png (1×) and
// background@2x.png (2×), which electron-builder combines into one Retina image (electron-builder.yml, dmg.background).
// `yarn dist` runs it. Chromium draws it (the Electron in node_modules, in a hidden offscreen window), with the
// app's own Satoshi font and Fredoka from build/fonts.
//
//   node scripts/dmg-background.ts
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const root = path.join(import.meta.dirname, '..');
const source = path.join(root, 'build', 'dmg-background.svg');
const outDir = path.join(root, 'out', 'dmg');
const fonts = path.join(root, 'src', 'renderer', 'assets', 'fonts');
/** The headline's font, only for this picture: Google Fonts' Fredoka (OFL), pinned in build/fonts/README.md. */
const fredoka = path.join(root, 'build', 'fonts', 'Fredoka.ttf');
const SIZE = { width: 540, height: 380 }; // the window, in points

/** The page: the SVG inline (an <img> couldn't use web fonts), filling the window. */
function page(svg: string): string {
  const face = (file: string, weight: number) =>
    `@font-face { font-family: Satoshi; font-weight: ${weight}; src: url(${pathToFileURL(path.join(fonts, file)).href}); }`;
  return `<!doctype html><meta charset="utf-8"><style>
    ${face('Satoshi-Regular.otf', 400)}
    ${face('Satoshi-Medium.otf', 500)}
    @font-face { font-family: Fredoka; font-weight: 300 700; src: url(${pathToFileURL(fredoka).href}); }
    html, body { margin: 0; overflow: hidden; }
    svg { display: block; width: 100vw; height: 100vh; }
  </style>${svg.replace(/<!--[\s\S]*?-->/g, '')}`;
}

/**
 * Electron's main process (CommonJS, no TS): loads the page at 2×, waits for the fonts, writes the 2× PNG and the
 * 1× one scaled down from it (one window: a second one in the same run fails to load).
 */
const MAIN = `
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const { html, width, height, out1x, out2x } = JSON.parse(process.argv[process.argv.length - 1]);
app.dock?.hide();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: width * 2, height: height * 2, useContentSize: true, show: false,
    frame: false, webPreferences: { offscreen: true } });
  await win.loadFile(html);
  await win.webContents.executeJavaScript(
    'document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))');
  const image = await win.webContents.capturePage();
  const size = image.getSize();
  if (size.width !== width * 2 || size.height !== height * 2) throw new Error('captured ' + size.width + 'x' + size.height);
  fs.writeFileSync(out2x, image.toPNG());
  fs.writeFileSync(out1x, image.resize({ width, height, quality: 'best' }).toPNG());
  app.quit();
}).catch((e) => { console.error(e); app.exit(1); });
`;

const svg = fs.readFileSync(source, 'utf8');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'test-live-dmg-'));
try {
  fs.mkdirSync(outDir, { recursive: true });
  const html = path.join(tmp, 'background.html');
  fs.writeFileSync(html, page(svg));
  const main = path.join(tmp, 'main.cjs');
  fs.writeFileSync(main, MAIN);
  const job = {
    html,
    ...SIZE,
    out1x: path.join(outDir, 'background.png'),
    out2x: path.join(outDir, 'background@2x.png'),
  };
  const electron = createRequire(import.meta.url)('electron') as unknown as string;
  // Scale 1: the 2× image is drawn as a page twice the size, not by the display's scale.
  await promisify(execFile)(electron, ['--force-device-scale-factor=1', main, JSON.stringify(job)]);
  console.log(`${path.relative(root, job.out1x)} and @2x: ${SIZE.width}×${SIZE.height} pt`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
