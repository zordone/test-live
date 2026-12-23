// Smoke test of the Electron app with Playwright (docs/app.md, "Tests"): start Default → program change → outage
// on/off → end → go live → add a channel with DVR on → start it. Along the way it checks that the preview plays (and
// plays again after Go live), that it doesn't count as a player, "Save and restart" on a live channel and the network
// URLs. Then the app lifecycle: closing the window keeps the streams running and the Dock icon reopens it, ⌘Q asks
// while channels run (Cancel keeps them, Quit stops them), a relaunch restores the window's place, the channels and
// the settings with nothing running, Keep awake in all three modes (`pmset -g assertions`, the "no players" time
// shortened), and the error states: FFmpeg missing, a taken port, no free port (then Try again), no certificate.
// It saves screenshots of every screen for the design review.
//
//   yarn test:smoke                     builds the app, then runs this
//   yarn test:smoke:dist                the same checks on the packaged app (dist/mac-arm64, after `yarn dist`)
//   node tests/integration/app-smoke.ts [--shots <dir>] [--app <Test Live.app>]
//                                       (shots default to out/screenshots; without --app it needs `electron-vite build`)
//
// The app runs with temporary userData folders (TEST_LIVE_USER_DATA): its own CA in a temporary folder, never the
// keychain. Ports: 7357/7358, or the next free ones when another instance runs. The error states use a vendor folder
// without FFmpeg or mkcert (TEST_LIVE_VENDOR_DIR) and ports the test holds itself.
import { execFile, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { _electron as electron, type ElectronApplication, type Locator, type Page } from 'playwright-core';
import { sleep } from './lib.ts';

const root = path.join(import.meta.dirname, '..', '..');
const { values } = parseArgs({
  options: {
    shots: { type: 'string', default: path.join(root, 'out', 'screenshots') },
    app: { type: 'string' },
  },
});
const shotsDir = values.shots;
/** The packaged app (--app), or the dev build run by the repo's Electron. */
const packagedApp = values.app ? path.resolve(values.app) : null;
fs.mkdirSync(shotsDir, { recursive: true });

const executablePath = packagedApp
  ? path.join(packagedApp, 'Contents', 'MacOS', 'Test Live')
  : (createRequire(import.meta.url)('electron') as string);
const tempDirs: string[] = [];
const tempDir = (what: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `test-live-smoke-${what}-`));
  tempDirs.push(d);
  return d;
};
const userData = tempDir('main');

let passed = 0;
function ok(what: string): void {
  passed++;
  console.log(`  ✓ ${what}`);
}

async function until<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 30_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    if (Date.now() > end) throw new Error(`timeout: ${what}${last ? ` (${(last as Error).message})` : ''}`);
    await sleep(250);
  }
}

/** The bits of the preview's <video> the checks read (the Node tsconfig has no DOM types). */
type VideoEl = { currentTime: number; dataset: Record<string, string | undefined> };

const textOf = async (l: Locator) => ((await l.textContent()) ?? '').trim();
const waitText = (what: string, l: Locator, want: string | RegExp, timeoutMs?: number) =>
  until(
    what,
    async () => {
      const t = await textOf(l);
      return typeof want === 'string' ? t === want : want.test(t);
    },
    timeoutMs,
  );

async function shot(page: Page, name: string): Promise<void> {
  // Let fades and slides finish.
  await sleep(500);
  await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
}

/** The preview's current video element plays: currentTime moves forward. Old elements are marked by `mark`. */
async function previewPlays(page: Page, what: string, timeoutMs = 60_000): Promise<void> {
  const video = page.getByTestId('preview-video');
  await until(
    what,
    async () => {
      const t0 = await video.evaluate((v: VideoEl) => (v.dataset.old ? -1 : v.currentTime));
      if (t0 < 0.5) return false;
      await sleep(1200);
      const t1 = await video.evaluate((v: VideoEl) => v.currentTime);
      return t1 > t0;
    },
    timeoutMs,
  );
}

/** Runs the main story. Ends with Default stopped and "DVR 30" live; returns DVR 30's network HLS URL (plain HTTP). */
async function run(app: ElectronApplication): Promise<string> {
  const page = await app.firstWindow();
  page.on('console', (m) => {
    if (m.type() === 'error') console.log(`  [renderer] ${m.text()}`);
  });
  const badge = page.getByTestId('status-badge');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const log = page.getByLabel('Event log');

  await waitText('Default is off air', badge, 'Off air');
  await until('the server is up', async () => await button('Start').isEnabled());
  ok('launches with "Default" off air (nothing auto-starts)');
  await shot(page, '1-control-room-off-air');

  // Start Default
  await button('Start').click();
  await waitText('Default goes live', badge, 'Live', 30_000);
  ok('Start → Live');
  await previewPlays(page, 'the preview plays');
  ok('the preview plays');

  // The preview is not a player.
  const hlsUrl = await textOf(page.getByTestId('url-hls'));
  const port = new URL(hlsUrl).port;
  const state = async () =>
    (await (await fetch(`http://127.0.0.1:${port}/api/ch/default/state`)).json()) as { players: number };
  if ((await state()).players !== 0) throw new Error(`the preview counts as a player: ${(await state()).players}`);
  ok(`the preview doesn't count as a player (${hlsUrl})`);

  // Program change
  await button('Program change').click();
  await waitText('the program change is logged', log, /Program change → Program \d+/);
  ok('Program change is logged');
  await shot(page, '2-control-room-live');

  // Outage on and off: wait until it is on air (the timer runs), so the gap is real.
  await button('Start outage').click();
  await waitText('outage badge', badge, 'Outage');
  await until(
    'the outage timer runs',
    async () => !(await textOf(page.locator('.veil-text'))).endsWith('00:00'),
    20_000,
  );
  ok('Start outage → Outage, timer running');
  await shot(page, '3-control-room-outage');
  await button('End outage').click();
  await waitText('back to live', badge, 'Live');
  await waitText('the outage end is logged', log, /Outage ended · \d+ s gap/);
  ok('End outage → Live, gap logged');

  // End stream → Go live again
  await button('End stream').click();
  await waitText('ended badge', badge, 'Ended');
  await button('Go live again').waitFor();
  ok('End stream → Ended, "Go live again" offered');
  await shot(page, '4-control-room-ended');
  await page.getByTestId('preview-video').evaluate((v: VideoEl) => (v.dataset.old = '1'));
  await button('Go live again').click();
  await waitText('live again', badge, 'Live');
  await waitText('go live is logged', log, /Went live again → Program \d+/);
  ok('Go live again → Live');
  await previewPlays(page, 'the preview reloads and plays after Go live', 90_000);
  ok('the preview reloaded itself and plays');

  // A new channel with DVR on: saved, then started.
  await page.getByRole('button', { name: 'New channel' }).click();
  await page.getByLabel('Name').fill('DVR test');
  await page.getByRole('switch', { name: 'DVR' }).click();
  await page.getByRole('button', { name: /^Advanced/ }).click();
  await shot(page, '5-channel-settings');
  await button('Save').click();
  await until('DVR test is selected', async () => (await textOf(page.locator('h1'))) === 'DVR test');
  await waitText('DVR test is saved, off air', badge, 'Off air');
  await button('Start').click();
  await waitText('DVR test goes live', badge, 'Live', 30_000);
  const dvr = await textOf(page.locator('.facts dd').first());
  if (dvr !== 'On · 30 min window') throw new Error(`DVR card says "${dvr}"`);
  ok('New channel "DVR test" with DVR on (30 min) → Live');
  await previewPlays(page, 'the DVR channel preview plays');
  await shot(page, '6-control-room-dvr-channel');

  // Edit while live: a rename just saves; a stream setting needs "Save and restart".
  await button('Settings').click();
  await page.getByLabel('Name').fill('DVR 30');
  await button('Save').waitFor();
  await page.getByRole('button', { name: 'Segment #' }).click();
  await shot(page, '7-channel-settings-live');
  await button('Save and restart').click();
  await waitText('the new name shows', page.locator('h1'), 'DVR 30');
  await waitText('DVR 30 is live again', badge, 'Live', 30_000);
  await waitText('the restart is logged', log, /Channel started/);
  ok('a live channel\'s settings: "Save and restart" restarts it with them');
  await previewPlays(page, 'the preview plays after the restart');

  // URLs for the network and the QR code
  const ipUrl = /^http:\/\/\d+\.\d+\.\d+\.\d+:\d+\/ch\/.+\/master\.m3u8$/;
  await button('Network').click();
  await waitText('network URL', page.getByTestId('url-hls'), ipUrl);
  ok("Network URLs: plain HTTP on the Mac's IP");
  const lanHls = await textOf(page.getByTestId('url-hls'));
  const res = await fetch(lanHls);
  if (!res.ok || !(await res.text()).startsWith('#EXTM3U')) throw new Error(`${lanHls}: HTTP ${res.status}`);
  ok('the network URL serves the playlist');
  await button('QR code').click();
  await page
    .getByRole('img', { name: /^QR code: http:\/\/\d/ })
    .first()
    .waitFor();
  ok('QR codes for the network URLs');
  await shot(page, '8-qr-code');
  await page.keyboard.press('Escape');

  // App settings from the sidebar: opens at the top.
  await page.getByRole('button', { name: 'App settings' }).click();
  await page.getByText('Keep Mac awake').waitFor();
  await shot(page, '9-app-settings');
  await page.keyboard.press('Escape');

  // HTTPS: the card's button opens App settings at the one HTTPS switch.
  await button('HTTPS off').click();
  const httpsSwitch = page.getByRole('switch', { name: 'Use HTTPS' });
  await until(
    'the HTTPS switch has focus',
    async () => (await page.locator('[aria-label="Use HTTPS"]:focus').count()) === 1,
  );
  await httpsSwitch.click();
  await until('HTTPS is on', async () => (await httpsSwitch.getAttribute('aria-checked')) === 'true');
  await page.getByRole('button', { name: /^(Trust on this Mac|Remove)$/ }).waitFor();
  await shot(page, '9b-app-settings-https');
  ok('HTTPS button → App settings at HTTPS; switching it on shows Trust on this Mac and Set up a device');
  await button('Set up a device').click();
  await page.getByRole('img', { name: /^QR code: http:\/\/.+\/ca$/ }).waitFor();
  await shot(page, '10-device-setup');
  await page.getByRole('button', { name: 'Back to app settings' }).click();
  await httpsSwitch.waitFor();
  ok('Set up a device: QR code to http://…/ca, back to App settings');
  await page.keyboard.press('Escape');
  await waitText('the card follows the HTTPS setting', page.getByTestId('url-hls'), /^https:\/\/\d/);
  await button('HTTPS on').waitFor();
  await button('QR code').click();
  await page
    .getByRole('img', { name: /^QR code: https:\/\/\d/ })
    .first()
    .waitFor();
  await page.keyboard.press('Escape');
  await button('This Mac').click();
  await waitText('this Mac over HTTPS', page.getByTestId('url-hls'), /^https:\/\/localhost:/);
  ok('the card, the QR codes and the This Mac URLs follow the HTTPS setting');

  // Stop
  await page.getByRole('button', { name: /^Default/ }).click();
  await button('Stop').click();
  await waitText('Default stops', badge, 'Off air');
  ok('Stop → Off air');
  return lanHls;
}

const PLACE = { x: 140, y: 90, width: 1100, height: 760 };

/** Moves the window somewhere new; the app saves its place shortly after. */
async function moveWindow(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }, b) => BrowserWindow.getAllWindows()[0]?.setBounds(b), PLACE);
  const file = path.join(userData, 'window-state.json');
  await until(
    'the window state is saved',
    () => Promise.resolve(fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(`"width": ${PLACE.width}`)),
    5_000,
  );
}

/** After a relaunch the window is where it was. */
async function checkPlace(app: ElectronApplication): Promise<void> {
  await app.firstWindow();
  const b = await until('the window shows', () =>
    app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0];
      return w?.isVisible() ? w.getBounds() : null;
    }),
  );
  if (JSON.stringify(b) !== JSON.stringify(PLACE))
    throw new Error(`window at ${JSON.stringify(b)}, expected ${JSON.stringify(PLACE)}`);
  ok("a relaunch restores the window's size and place");
}

const playlistOk = async (url: string) => {
  const r = await fetch(url, { headers: { 'User-Agent': 'smoke-player' } });
  return r.ok && (await r.text()).startsWith('#EXTM3U');
};

/** Closing the window keeps the app and its streams running; the Dock icon ("activate") brings the window back. */
async function closeAndReopen(app: ElectronApplication, lanHls: string): Promise<Page> {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await until(
    'the window is closed',
    async () => (await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)) === 0,
  );
  await sleep(1500);
  if (!(await app.evaluate(({ app }) => app.isReady()))) throw new Error('the app quit with its window');
  if (!(await playlistOk(lanHls))) throw new Error(`${lanHls} stopped with the window`);
  ok('closing the window keeps the app running, and the streams with it');
  const next = app.waitForEvent('window');
  await app.evaluate(({ app }) => app.emit('activate'));
  const page = await next;
  await page
    .getByRole('button', { name: /^DVR 30/ })
    .locator('.dot-live')
    .waitFor();
  ok('the Dock icon reopens the window, the channel still live');
  return page;
}

/** Answers the ⌘Q question with `answer` (0 Quit, 1 Cancel) and records what was asked. */
async function answerQuit(app: ElectronApplication, answer: 0 | 1): Promise<void> {
  await app.evaluate(({ dialog }, a) => {
    const g = globalThis as { asked?: string[] };
    g.asked ??= [];
    dialog.showMessageBox = (...args: unknown[]) => {
      g.asked!.push((args.at(-1) as { detail: string }).detail);
      return Promise.resolve({ response: a, checkboxChecked: false });
    };
  }, answer);
}
const asked = (app: ElectronApplication) => app.evaluate(() => (globalThis as { asked?: string[] }).asked ?? []);

/** Waits until the app's process has exited (Playwright's close() returns when its connection closes). */
async function exited(app: ElectronApplication, timeoutMs = 15_000): Promise<void> {
  const p = processOf(app);
  await until('the app exits', () => Promise.resolve(p.exitCode !== null || p.signalCode !== null), timeoutMs);
}

/** ⌘Q while a channel runs asks first: Cancel keeps everything running, Quit stops the streams and exits. */
async function quitAsks(app: ElectronApplication, lanHls: string): Promise<void> {
  await answerQuit(app, 1);
  await app.evaluate(({ app }) => app.quit());
  const q = await until('the quit question', async () => {
    const a = await asked(app);
    return a.length ? a : null;
  });
  const want = '“DVR 30” is running. Quitting stops it, and players lose the stream.';
  if (q[0] !== want) throw new Error(`asked "${q[0]}"`);
  await sleep(1000);
  if (!(await playlistOk(lanHls))) throw new Error('Cancel stopped the stream');
  ok('⌘Q with a channel running asks first; Cancel keeps it running');
  await answerQuit(app, 0);
  await app.close();
  await exited(app);
  const gone = await fetch(lanHls).then(
    () => false,
    () => true,
  );
  if (!gone) throw new Error(`${lanHls} still answers after Quit`);
  ok('Quit stops the streams and the app');
}

/** After a relaunch: the channels and settings are back, and nothing runs. */
async function checkPersisted(app: ElectronApplication): Promise<void> {
  const page = await app.firstWindow();
  const badge = page.getByTestId('status-badge');
  const dvr = page.getByRole('button', { name: /^DVR 30/ });
  await dvr.waitFor();
  const names = await page.locator('.channel-name').allTextContents();
  if (names.join(',') !== 'Default,DVR 30') throw new Error(`channels after relaunch: ${names.join(', ')}`);
  if ((await page.locator('.dot-live, .dot-outage, .dot-ended').count()) !== 0)
    throw new Error('a channel runs after the relaunch');
  await dvr.click();
  await waitText('DVR 30 is off air', badge, 'Off air');
  const facts = await textOf(page.locator('.facts dd').first());
  if (facts !== 'On · 30 min window') throw new Error(`DVR card says "${facts}"`);
  await waitText('HTTPS is still on', page.getByTestId('url-hls'), /^https:\/\/localhost:/);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const segment = page.getByRole('button', { name: 'Segment #' });
  if ((await segment.getAttribute('aria-pressed')) !== 'true') throw new Error('Segment # is off again');
  await page.keyboard.press('Escape');
  const stored = JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8')) as { version: number };
  if (stored.version !== 1) throw new Error('settings.json has no version');
  ok('a relaunch restores the channels and settings (DVR 30 with DVR and Segment #, HTTPS on), all off air');
}

const execFileP = promisify(execFile);
/** Whether the app's main process holds the Mac awake (powerSaveBlocker → NoIdleSleepAssertion "Electron"). */
async function holdsAwake(pid: number): Promise<boolean> {
  const { stdout } = await execFileP('pmset', ['-g', 'assertions']);
  return stdout.split('\n').some((l) => l.includes(`pid ${pid}(`) && l.includes('NoIdleSleepAssertion'));
}

/** Keep Mac awake in all three modes, checked with `pmset -g assertions`; the "no players" time is 6 s here. */
async function keepAwake(): Promise<void> {
  const app = await launch(tempDir('awake'), { TEST_LIVE_KEEP_AWAKE_IDLE_MS: '6000' });
  try {
    const pid = processOf(app).pid!;
    const page = await app.firstWindow();
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const awake = (want: boolean, what: string, ms = 10_000) =>
      until(what, async () => (await holdsAwake(pid)) === want, ms);
    await until('the server is up', async () => await button('Start').isEnabled());
    if (await holdsAwake(pid)) throw new Error('awake with nothing running');

    // While players are watching (the default): a start counts, then 6 s without players lets the Mac sleep.
    await button('Start').click();
    await waitText('Default goes live', page.getByTestId('status-badge'), 'Live', 30_000);
    await awake(true, 'a start keeps the Mac awake');
    await awake(false, 'no players for 6 s lets the Mac sleep (the preview is not a player)', 20_000);
    ok('While players are watching: awake after a start, asleep after the no-players time (preview excluded)');
    const url = await textOf(page.getByTestId('url-hls'));
    if (!(await playlistOk(url))) throw new Error(`${url} does not play`);
    await awake(true, 'a player keeps the Mac awake again');
    ok('…and a player keeps it awake again');

    await page.getByRole('button', { name: 'App settings' }).click();
    await waitText('the status shows it', page.getByTestId('keep-awake-status'), 'Keeping your Mac awake now.');
    await shot(page, '11-app-settings-keep-awake');
    const option = (title: string) => page.locator('.option-title', { hasText: new RegExp(`^${title}$`) });
    await option('Off').click();
    await awake(false, 'Off lets the Mac sleep');
    ok('Off: never holds the Mac awake');
    await option('While a channel is live').click();
    await awake(true, 'While a channel is live holds it');
    await page.keyboard.press('Escape');
    await button('Stop').click();
    await awake(false, 'stopping every channel lets the Mac sleep');
    ok('While a channel is live: awake until every channel stops');
  } finally {
    await quit(app);
  }
}

/** Holds `count` ports from `start` on (any free run of them when start is 0), as another app would. */
async function holdPorts(count: number): Promise<{ from: number; close: () => Promise<void> }> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const from = 20_000 + Math.floor(Math.random() * 20_000);
    const servers: net.Server[] = [];
    try {
      for (let p = from; p < from + count; p++) {
        const srv = net.createServer();
        await new Promise<void>((resolve, reject) => {
          srv.once('error', reject);
          srv.listen({ port: p, host: '::', ipv6Only: false }, resolve);
        });
        servers.push(srv);
      }
      const close = () => Promise.all(servers.map((x) => new Promise((r) => x.close(r)))).then(() => {});
      return { from, close };
    } catch {
      await Promise.all(servers.map((x) => new Promise((r) => x.close(r))));
    }
  }
  throw new Error('could not find free ports to hold');
}

/** A userData folder whose settings.json already holds these settings (the Default channel, off air). */
function userDataWith(what: string, settings: object): string {
  const dir = tempDir(what);
  const channels = [
    {
      id: 'default',
      name: 'Default',
      dvr: { enabled: false, windowMinutes: 30 },
      overlay: { clock: true, rendition: true, program: true, segment: false },
      segmentDuration: 6,
      frameRate: 30,
      renditions: ['1080p', '720p', '540p', '360p'],
    },
  ];
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ version: 1, channels, settings }));
  return dir;
}

/** The error states, each in its own app: what the user sees, and that it says what to do. */
async function errorStates(): Promise<void> {
  const vendor = packagedApp ? path.join(packagedApp, 'Contents', 'Resources', 'vendor') : path.join(root, 'vendor');
  const noBinaries = { FFMPEG_PATH: '', FFPROBE_PATH: '', MKCERT_PATH: '' };

  // FFmpeg missing: a vendor folder without it.
  let app = await launch(tempDir('noffmpeg'), { ...noBinaries, TEST_LIVE_VENDOR_DIR: tempDir('vendor-empty') });
  try {
    const page = await app.firstWindow();
    const problem = page.getByTestId('problem');
    const hint = packagedApp
      ? /FFmpeg is missing.*Reinstall Test Live from its \.dmg/
      : /FFmpeg is missing.*yarn fetch-binaries/;
    await waitText('the FFmpeg problem shows', problem, hint);
    if (await page.getByRole('button', { name: 'Start', exact: true }).isEnabled()) throw new Error('Start is enabled');
    await shot(page, '12-error-ffmpeg-missing');
    ok('FFmpeg missing: says so, where it looked and what to do; Start is off');
  } finally {
    await quit(app);
  }

  // No mkcert (no certificate, so no HTTPS) and the HTTP port taken by another app.
  const noMkcert = tempDir('vendor-nomkcert');
  for (const b of ['ffmpeg', 'ffprobe']) fs.symlinkSync(path.join(vendor, b), path.join(noMkcert, b));
  const held = await holdPorts(1);
  app = await launch(
    userDataWith('https', { keepAwake: 'off', https: true, ports: { http: held.from, https: held.from + 40 } }),
    { ...noBinaries, TEST_LIVE_VENDOR_DIR: noMkcert },
  );
  try {
    const page = await app.firstWindow();
    const card = page.getByRole('region', { name: 'Stream URLs' });
    await waitText(
      'the port notice',
      card,
      new RegExp(`Port ${held.from} is taken, so these URLs use ${held.from + 1}`),
    );
    await waitText('the HTTPS notice', card, /HTTPS isn't working, so these URLs use plain HTTP/);
    await waitText('plain HTTP URLs', page.getByTestId('url-hls'), new RegExp(`^http://localhost:${held.from + 1}/`));
    await shot(page, '13-error-port-taken-no-https');
    ok('a taken port and HTTPS not working: the Stream URLs card says so, the URLs use what works');
    await page.getByRole('button', { name: 'HTTPS off', exact: true }).click();
    await page.getByText(/^HTTPS isn't working: Could not create the HTTPS certificate: mkcert is missing/).waitFor();
    await page.getByRole('button', { name: 'Try again', exact: true }).waitFor();
    await shot(page, '14-error-https-app-settings');
    ok('the certificate problem shows in App settings, with Try again');
  } finally {
    await quit(app);
    await held.close();
  }

  // No free port at all: then the ports come free and Try again starts the server.
  const block = await holdPorts(20);
  app = await launch(
    userDataWith('ports', { keepAwake: 'off', https: false, ports: { http: block.from, https: block.from + 40 } }),
  );
  try {
    const page = await app.firstWindow();
    const problem = page.getByTestId('problem');
    await waitText('the port problem shows', problem, new RegExp(`No free port.*${block.from} to ${block.from + 19}`));
    await problem.getByRole('button', { name: 'App settings', exact: true }).waitFor();
    await shot(page, '15-error-no-free-port');
    await block.close();
    await problem.getByRole('button', { name: 'Try again', exact: true }).click();
    await problem.waitFor({ state: 'detached' });
    await until('Start is enabled', () => page.getByRole('button', { name: 'Start', exact: true }).isEnabled());
    ok('no free port: says so with App settings and Try again; Try again recovers once a port is free');
  } finally {
    await quit(app);
  }
}

/** Each app's process, kept at launch: Playwright's app.process() throws once its connection is closed. */
const processes = new WeakMap<ElectronApplication, ChildProcess>();
const processOf = (app: ElectronApplication) => processes.get(app)!;

async function launch(dir: string, env: Record<string, string> = {}): Promise<ElectronApplication> {
  const app = await electron.launch({
    executablePath,
    args: packagedApp ? [] : [root],
    env: { ...process.env, TEST_LIVE_USER_DATA: dir, ELECTRON_RENDERER_URL: '', ...env },
  });
  processes.set(app, app.process());
  return app;
}

/** Quits for good: answers the ⌘Q question with Quit if it comes, and makes sure the process is gone. */
async function quit(app: ElectronApplication): Promise<void> {
  const p = processOf(app);
  if (p.exitCode !== null || p.signalCode !== null) return;
  try {
    await answerQuit(app, 0);
    await app.close();
    await exited(app);
  } catch {
    p.kill('SIGKILL');
  }
}

let app = await launch(userData);
let failed = false;
try {
  console.log('Test Live smoke test');
  const lanHls = await run(app);
  await moveWindow(app);
  await closeAndReopen(app, lanHls);
  await quitAsks(app, lanHls);
  app = await launch(userData);
  await checkPlace(app);
  await checkPersisted(app);
  await quit(app);
  await keepAwake();
  await errorStates();
} catch (e) {
  failed = true;
  console.error(`  ✗ ${(e as Error).message}`);
  try {
    await (await app.firstWindow()).screenshot({ path: path.join(shotsDir, 'failure.png') });
  } catch {
    // the window may be gone
  }
} finally {
  await quit(app);
  for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
}
console.log(`${passed} checks passed${failed ? ', then a failure' : ''}. Screenshots: ${shotsDir}`);
process.exit(failed ? 1 : 0);
