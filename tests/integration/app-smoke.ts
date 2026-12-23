// Smoke test of the Electron app with Playwright (PLAN M3): start Default → program change → outage on/off → end →
// go live → add a channel with DVR on → start it. Along the way it checks that the preview plays (and plays again
// after Go live), that it doesn't count as a player, "Save and restart" on a live channel, the network URLs, and that
// a relaunch restores the window's place. It saves screenshots of every screen for the design review.
//
//   yarn test:smoke                     builds the app, then runs this
//   node tests/integration/app-smoke.ts [--shots <dir>]   (default out/screenshots; needs `electron-vite build`)
//
// The app runs with a temporary userData folder (TEST_LIVE_USER_DATA): its own CA in a temporary folder, never the
// keychain. Ports: 7357/7358, or the next free ones when another instance runs.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { _electron as electron, type ElectronApplication, type Locator, type Page } from 'playwright-core';
import { sleep } from './lib.ts';

const root = path.join(import.meta.dirname, '..', '..');
const { values } = parseArgs({
  options: { shots: { type: 'string', default: path.join(root, 'out', 'screenshots') } },
});
const shotsDir = values.shots;
fs.mkdirSync(shotsDir, { recursive: true });

const electronBin = createRequire(import.meta.url)('electron') as string;
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'test-live-smoke-'));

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

async function run(app: ElectronApplication): Promise<void> {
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

const launch = () =>
  electron.launch({
    executablePath: electronBin,
    args: [root],
    env: { ...process.env, TEST_LIVE_USER_DATA: userData, ELECTRON_RENDERER_URL: '' },
  });

let app = await launch();
let failed = false;
try {
  console.log('Test Live smoke test');
  await run(app);
  await moveWindow(app);
  await app.close();
  app = await launch();
  await checkPlace(app);
} catch (e) {
  failed = true;
  console.error(`  ✗ ${(e as Error).message}`);
  try {
    await (await app.firstWindow()).screenshot({ path: path.join(shotsDir, 'failure.png') });
  } catch {
    // the window may be gone
  }
} finally {
  await app.close();
  fs.rmSync(userData, { recursive: true, force: true });
}
console.log(`${passed} checks passed${failed ? ', then a failure' : ''}. Screenshots: ${shotsDir}`);
process.exit(failed ? 1 : 0);
