// Records the README's demo (docs/demo.gif and docs/demo.mp4) from the packaged app, so it can be re-recorded
// whenever the UI changes:
//
//   yarn dist && yarn record-demo [--app <Test Live.app>] [--out <dir>] [--keep-frames]
//
// Story: launch → start Default → "Now you have a local live stream" → "Change programs, inject outages, or end it
// with a single click" → Program change (the colour changes) → Outage on/off → End stream → Go live again → "Create
// another channel with DVR": + a new channel "DVR test", DVR on, window 30 → 45 min → start → "Now you have a second
// stream, with a 45-minute DVR window".
//
// How: Playwright for Electron drives the app (a fresh, temporary userData: the first-run "Default", its own CA, never
// the keychain). A cursor, its click ripple, the captions and the window's traffic lights are drawn into the page, as
// the real ones aren't captured. The frames come from Chromium's screencast (the page only, at its own frame rate,
// with timestamps). Waiting for the stream (going live, a change reaching the preview's live delay) is sped up, so
// the clip stays around 30 s. FFmpeg turns the frames into an MP4 and a GIF (palette, 960 px, 15 fps).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { _electron as electron, type CDPSession, type Locator, type Page } from 'playwright-core';
import { DEFAULT_PORTS } from '../src/shared/app-info.ts';

const root = path.join(import.meta.dirname, '..');
const { values } = parseArgs({
  options: {
    app: { type: 'string', default: path.join(root, 'dist', 'mac-arm64', 'Test Live.app') },
    out: { type: 'string', default: path.join(root, 'docs') },
    'keep-frames': { type: 'boolean', default: false },
  },
});
const appPath = path.resolve(values.app);
const executablePath = path.join(appPath, 'Contents', 'MacOS', 'Test Live');
if (!fs.existsSync(executablePath)) {
  console.error(`No packaged app at ${appPath}: run \`yarn dist\` first (or pass --app).`);
  process.exit(1);
}
const ffmpeg = process.env.FFMPEG_PATH || path.join(root, 'vendor', 'ffmpeg');

// With a default port taken (usually another Test Live running), the app would show "Port 7357 is taken" in the clip.
const portFree = (port: number) =>
  new Promise<boolean>((resolve) => {
    const s = net.createServer().once('error', () => resolve(false));
    s.listen(port, '::', () => s.close(() => resolve(true)));
  });
for (const port of Object.values(DEFAULT_PORTS)) {
  if (!(await portFree(port))) {
    console.error(`Port ${port} is in use (is Test Live running?). Quit it, then record again.`);
    process.exit(1);
  }
}

/** The window's content size: the app's default width, a little shorter (nothing below the live controls). */
const SIZE = { width: 1280, height: 780 };
/** How much faster the waits for the stream run in the clip. */
const FAST = 12;
const GIF = { width: 960, fps: 15, maxBytes: 8 * 1024 * 1024 };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'test-live-demo-'));
const framesDir = path.join(work, 'frames');
fs.mkdirSync(framesDir);
const userData = path.join(work, 'userData');

// ---------------------------------------------------------------------------------------------------------------
// Frames: Chromium's screencast sends a frame whenever the page changes, with its timestamp (seconds).

interface Frame {
  file: string;
  t: number;
}
const frames: Frame[] = [];
/** Playback speed from a moment on (seconds, the screencast's clock). */
const speeds: { t: number; speed: number }[] = [];
let lastFrameT = 0;

async function startScreencast(cdp: CDPSession): Promise<void> {
  cdp.on('Page.screencastFrame', (f) => {
    void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
    const t = f.metadata.timestamp ?? Date.now() / 1000;
    const file = path.join(framesDir, `f${String(frames.length).padStart(5, '0')}.jpg`);
    fs.writeFileSync(file, Buffer.from(f.data, 'base64'));
    frames.push({ file, t });
    lastFrameT = t;
  });
  await cdp.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 92,
    maxWidth: SIZE.width * 2,
    maxHeight: SIZE.height * 2,
    everyNthFrame: 1,
  });
}

/** From now on the clip plays at `speed` (FAST while waiting for the stream, 1 otherwise). */
function setSpeed(speed: number): void {
  speeds.push({ t: Math.max(Date.now() / 1000, lastFrameT), speed });
}
const speedAt = (t: number) => speeds.findLast((s) => s.t <= t)?.speed ?? 1;

/** Waits for `fn` with the clip sped up, then holds normal speed. */
async function fastUntil(what: string, fn: () => Promise<boolean>, timeoutMs = 90_000): Promise<void> {
  setSpeed(FAST);
  const end = Date.now() + timeoutMs;
  try {
    for (;;) {
      if (await fn().catch(() => false)) return;
      if (Date.now() > end) throw new Error(`timeout: ${what}`);
      await sleep(200);
    }
  } finally {
    setSpeed(1);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The cursor, the click ripple, captions and the traffic lights, drawn into the page (the real ones aren't captured).

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- these run in the page: the Node tsconfig has no DOM types */
async function injectStage(page: Page): Promise<void> {
  await page.evaluate(() => {
    const d = (globalThis as any).document;
    const style = d.createElement('style');
    style.textContent = `
      #demo-stage { position: fixed; inset: 0; pointer-events: none; z-index: 2147483647; }
      #demo-cursor { position: absolute; left: 0; top: 0; width: 26px; height: 26px; transform: translate(640px, 420px);
        transition: transform 700ms cubic-bezier(.45,.05,.25,1); filter: drop-shadow(0 2px 3px rgba(0,0,0,.45)); }
      .demo-ripple { position: absolute; width: 44px; height: 44px; margin: -22px 0 0 -22px; border-radius: 50%;
        background: rgba(172,243,208,.45); border: 2px solid rgba(172,243,208,.9);
        animation: demo-ripple 520ms ease-out forwards; }
      @keyframes demo-ripple { from { transform: scale(.25); opacity: 1 } to { transform: scale(1.4); opacity: 0 } }
      #demo-caption { position: absolute; left: 50%; bottom: 34px; transform: translate(-50%, 12px); opacity: 0;
        transition: opacity 350ms ease, transform 350ms ease; padding: 12px 22px; border-radius: 12px;
        background: rgba(9,16,14,.92); border: 1px solid rgba(172,243,208,.35); color: #e8f5ee;
        font: 600 20px/1.3 Satoshi, -apple-system, sans-serif; white-space: nowrap; }
      #demo-caption.on { opacity: 1; transform: translate(-50%, 0); }
      .demo-light { position: absolute; top: 19px; width: 12px; height: 12px; border-radius: 50%; }`;
    d.head.append(style);
    const stage = d.createElement('div');
    stage.id = 'demo-stage';
    // macOS traffic lights where the window draws them (src/main/window.ts, TRAFFIC_LIGHTS).
    ['#ff5f57', '#febc2e', '#28c840'].forEach((c, i) => {
      const l = d.createElement('span');
      l.className = 'demo-light';
      l.style.left = `${20 + i * 20}px`;
      l.style.background = c;
      stage.append(l);
    });
    stage.insertAdjacentHTML(
      'beforeend',
      `<svg id="demo-cursor" viewBox="0 0 26 26"><path d="M4 2.5v19.2l5.1-4.6 3.4 7.4 3.3-1.5-3.3-7.2 6.9-.4z"
        fill="#fff" stroke="#111" stroke-width="1.4" stroke-linejoin="round"/></svg><div id="demo-caption"></div>`,
    );
    d.body.append(stage);
  });
}

let cursorAt = { x: 640, y: 420 };
/** Glides the cursor to a point (its tip), taking longer for longer ways (or `step` ms, for a drag's small steps). */
async function glide(page: Page, x: number, y: number, step?: number): Promise<void> {
  const ms = step ?? Math.round(Math.min(900, Math.max(450, Math.hypot(x - cursorAt.x, y - cursorAt.y) * 1.1)));
  await page.evaluate(
    ({ x, y, ms }) => {
      const c = (globalThis as any).document.getElementById('demo-cursor');
      c.style.transitionDuration = `${ms}ms`;
      c.style.transform = `translate(${x - 4}px, ${y - 2}px)`;
    },
    { x, y, ms },
  );
  cursorAt = { x, y };
  await sleep(step ?? ms + 150);
}

async function pointAt(page: Page, target: Locator): Promise<void> {
  const box = await target.boundingBox();
  if (!box) throw new Error('target not visible');
  await glide(page, Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2));
}

/** Glides to the target, shows the ripple and clicks it for real. */
async function click(page: Page, target: Locator, pauseMs = 600): Promise<void> {
  await target.waitFor({ state: 'visible' });
  await pointAt(page, target);
  await page.evaluate(({ x, y }) => {
    const d = (globalThis as any).document;
    const r = d.createElement('div');
    r.className = 'demo-ripple';
    r.style.left = `${x}px`;
    r.style.top = `${y}px`;
    d.getElementById('demo-stage').append(r);
    setTimeout(() => r.remove(), 600);
  }, cursorAt);
  await sleep(120);
  await target.click();
  await sleep(pauseMs);
}

/** Drags a range input's thumb to `to` with the real mouse, the cursor following along. */
async function drag(page: Page, range: Locator, to: number): Promise<void> {
  const box = await range.boundingBox();
  if (!box) throw new Error('slider not visible');
  const [from, min, max] = await Promise.all([
    range.inputValue(),
    range.getAttribute('min'),
    range.getAttribute('max'),
  ]).then((v) => v.map(Number) as [number, number, number]);
  const THUMB = 18; // .range::-webkit-slider-thumb
  const xAt = (v: number) => Math.round(box.x + THUMB / 2 + ((v - min) / (max - min)) * (box.width - THUMB));
  const y = Math.round(box.y + box.height / 2);
  await glide(page, xAt(from), y);
  await page.mouse.move(xAt(from), y);
  await page.mouse.down();
  const STEPS = 16;
  for (let i = 1; i <= STEPS; i++) {
    const x = Math.round(xAt(from) + ((xAt(to) - xAt(from)) * i) / STEPS);
    await page.mouse.move(x, y);
    await glide(page, x, y, 40);
  }
  await page.mouse.up();
  const now = await range.inputValue();
  if (Number(now) !== to) throw new Error(`dragged the slider to ${now}, not ${to}`);
}

async function caption(page: Page, text: string | null): Promise<void> {
  await page.evaluate((text) => {
    const c = (globalThis as any).document.getElementById('demo-caption');
    if (text) c.textContent = text;
    c.classList.toggle('on', !!text);
  }, text);
  await sleep(400);
}

/**
 * The preview's colour in the middle of the picture (the background: the overlay keeps to the edges), as "r,g,b";
 * null until it has a frame. A program change shows as a new colour.
 */
function previewColour(page: Page): Promise<string | null> {
  return page.getByTestId('preview-video').evaluate((v: any) => {
    if (!v.videoWidth || v.currentTime < 0.5) return null;
    const c = (globalThis as any).document.createElement('canvas');
    c.width = c.height = 1;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(v, v.videoWidth / 2, v.videoHeight * 0.55, 1, 1, 0, 0, 1, 1);
    return Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)).join(',');
  });
}
/* eslint-enable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */

const differs = (a: string, b: string) => {
  const x = a.split(',').map(Number);
  const y = b.split(',').map(Number);
  return x.some((v, i) => Math.abs(v - (y[i] ?? v)) > 6);
};

/** The preview plays: a picture, and its time moves. */
async function previewPlays(page: Page): Promise<boolean> {
  const video = page.getByTestId('preview-video');
  const t0 = await video.evaluate((v: { currentTime: number }) => v.currentTime);
  if (t0 < 0.5) return false;
  await sleep(300);
  return (await video.evaluate((v: { currentTime: number }) => v.currentTime)) > t0;
}

// ---------------------------------------------------------------------------------------------------------------

async function record(): Promise<void> {
  const app = await electron.launch({
    executablePath,
    // Keep painting when the window is covered (the screencast only sees what the page paints).
    args: ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'],
    env: { ...process.env, TEST_LIVE_USER_DATA: userData },
  });
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }, size) => {
      const [w] = BrowserWindow.getAllWindows();
      if (!w) throw new Error('no window');
      w.webContents.setBackgroundThrottling(false);
      w.setContentSize(size.width, size.height);
      w.center();
    }, SIZE);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const badge = page.getByTestId('status-badge');
    const badgeIs = async (s: string) => ((await badge.textContent()) ?? '').trim() === s;

    await button('Start').waitFor();
    await until('the server is up', () => button('Start').isEnabled());
    await injectStage(page);
    await sleep(500);

    const cdp = await page.context().newCDPSession(page);
    await startScreencast(cdp);
    setSpeed(1);
    await sleep(1500);

    // Start Default.
    await click(page, button('Start'), 200);
    await fastUntil(
      'Default goes live and the preview plays',
      async () => (await badgeIs('Live')) && previewPlays(page),
    );
    await sleep(500);
    await caption(page, 'Now you have a local live stream');
    await pointAt(page, page.getByTestId('url-hls'));
    await sleep(1000);
    await pointAt(page, page.getByTestId('url-dash'));
    await sleep(800);
    await caption(page, null);

    // Program change: wait until the preview shows the new colour (after its live delay).
    const before = await previewColour(page);
    await caption(page, 'Change programs, inject outages, or end it with a single click');
    await click(page, button('Program change'), 300);
    await fastUntil('the new program reaches the preview', async () => {
      const now = await previewColour(page);
      return !!before && !!now && differs(before, now);
    });
    await sleep(1400);
    await caption(page, null);

    // Outage on, then off.
    await click(page, button('Start outage'), 200);
    await fastUntil(
      'the outage is on air',
      async () => !((await page.locator('.veil-text').textContent()) ?? '').endsWith('00:00'),
    );
    await sleep(1500);
    await click(page, button('End outage'), 800);
    await fastUntil('back on air', async () => (await badgeIs('Live')) && previewPlays(page));
    await sleep(600);

    // End the stream, then go live again (the preview reloads by itself).
    await click(page, button('End stream'), 1300);
    await click(page, button('Go live again'), 200);
    await fastUntil('live again and the preview plays', async () => (await badgeIs('Live')) && previewPlays(page));
    await sleep(1000);

    // A second channel with DVR on, a 45-minute window.
    await caption(page, 'Create another channel with DVR');
    await click(page, page.getByRole('button', { name: 'New channel' }), 500);
    const name = page.getByLabel('Name');
    await click(page, name, 150);
    await name.fill('');
    await name.pressSequentially('DVR test', { delay: 85 });
    await sleep(300);
    await click(page, page.getByRole('switch', { name: 'DVR' }), 600);
    await drag(page, page.locator('#cs-win'), 45);
    await sleep(500);
    await click(page, button('Save'), 600);
    await caption(page, null);
    await click(page, button('Start'), 200);
    await fastUntil(
      'DVR test goes live and the preview plays',
      async () => (await badgeIs('Live')) && previewPlays(page),
    );
    await sleep(400);
    await caption(page, 'Now you have a second stream, with a 45-minute DVR window');
    await pointAt(page, page.locator('.facts dd').first());
    await sleep(2600);
    await caption(page, null);
    await sleep(300);

    await cdp.send('Page.stopScreencast');
  } finally {
    // Quitting asks first while channels run (a native dialog): answer it with Quit.
    await app
      .evaluate(({ dialog }) => {
        dialog.showMessageBox = () => Promise.resolve({ response: 0, checkboxChecked: false });
      })
      .catch(() => {});
    await app.close().catch(() => {});
  }
}

async function until(what: string, fn: () => Promise<boolean>, timeoutMs = 30_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!(await fn().catch(() => false))) {
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await sleep(200);
  }
}

/** The ffmpeg concat list: each frame held until the next one, shortened where the clip runs fast. */
function concatList(): string {
  const lines = ['ffconcat version 1.0'];
  frames.forEach((f, i) => {
    const next = frames[i + 1]?.t ?? f.t + 0.5;
    lines.push(`file '${f.file}'`, `duration ${((next - f.t) / speedAt(f.t)).toFixed(4)}`);
  });
  // The concat demuxer ignores the last frame's duration unless the frame is listed again.
  lines.push(`file '${frames.at(-1)!.file}'`);
  return lines.join('\n');
}

async function encode(): Promise<{ mp4: string; gif: string }> {
  const run = promisify(execFile);
  const list = path.join(work, 'frames.ffconcat');
  fs.writeFileSync(list, concatList());
  fs.mkdirSync(values.out, { recursive: true });
  const mp4 = path.join(values.out, 'demo.mp4');
  const gif = path.join(values.out, 'demo.gif');
  const input = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list];
  await run(ffmpeg, [
    ...input,
    ...['-vf', `fps=30,scale=${SIZE.width * 2}:-2:flags=lanczos,format=yuv420p`],
    ...['-c:v', 'libx264', '-preset', 'slow', '-crf', '20', '-movflags', '+faststart', mp4],
  ]);
  await run(ffmpeg, [
    ...input,
    '-vf',
    `fps=${GIF.fps},scale=${GIF.width}:-1:flags=lanczos,split[a][b];` +
      '[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle',
    gif,
  ]);
  return { mp4, gif };
}

console.log(`Recording the demo from ${appPath}`);
try {
  await record();
  if (frames.length < 10) throw new Error(`only ${frames.length} frames captured`);
  const clip = frames.reduce((s, f, i) => s + ((frames[i + 1]?.t ?? f.t) - f.t) / speedAt(f.t), 0);
  console.log(`${frames.length} frames, a ${clip.toFixed(1)} s clip. Encoding…`);
  const { mp4, gif } = await encode();
  const size = fs.statSync(gif).size;
  console.log(
    `${path.relative(root, gif)}: ${(size / 1024 / 1024).toFixed(1)} MB · ${path.relative(root, mp4)}: ${(fs.statSync(mp4).size / 1024 / 1024).toFixed(1)} MB`,
  );
  if (size > GIF.maxBytes) {
    console.error(`The GIF is over ${GIF.maxBytes / 1024 / 1024} MB.`);
    process.exitCode = 1;
  }
} finally {
  if (values['keep-frames']) console.log(`Frames kept in ${work}`);
  else fs.rmSync(work, { recursive: true, force: true });
}
