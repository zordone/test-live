import { app, BrowserWindow, clipboard, ipcMain, nativeTheme, screen, type IpcMainInvokeEvent } from 'electron';
import path from 'node:path';
import { devPlayerAssets, packagedPlayerAssets } from '../engine/player-assets.ts';
import { APP_NAME } from '../shared/app-info.ts';
import { IPC, type SaveMode } from '../shared/ipc.ts';
import { AppController } from './app-controller.ts';
import { vendorDir } from './paths.ts';
import { loadWindowState, placeWindow, saveWindowState } from './window-state.ts';
import { mainWindowOptions, WINDOW_SIZE } from './window.ts';

// One userData folder for dev and packaged builds, and the one `yarn engine` uses for its CA (<userData>/tls):
// ~/Library/Application Support/Test Live. The smoke test points it at a temporary folder instead.
app.setName(APP_NAME);
app.setPath('userData', process.env.TEST_LIVE_USER_DATA || path.join(app.getPath('appData'), APP_NAME));
// The UI is dark: so are the title bar and native controls.
nativeTheme.themeSource = 'dark';

const devServerUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;
let win: BrowserWindow | null = null;

const controller = new AppController({
  vendorDir: vendorDir(),
  tlsDir: path.join(app.getPath('userData'), 'tls'),
  player: app.isPackaged ? packagedPlayerAssets(process.resourcesPath) : devPlayerAssets(app.getAppPath()),
  appVersion: app.getVersion(),
  onChange: () => pushSnapshot(),
});

// The UI gets a fresh snapshot after every change (batched) and once a second (timers, players, the live edge).
let pushQueued = false;
function pushSnapshot(): void {
  if (pushQueued) return;
  pushQueued = true;
  setImmediate(() => {
    pushQueued = false;
    if (win && !win.isDestroyed()) win.webContents.send(IPC.snapshot, controller.snapshot());
  });
}
setInterval(pushSnapshot, 1000).unref();

function createWindow(): void {
  // Reopen where it was last time, if that place is still on a screen.
  const userData = app.getPath('userData');
  const place = placeWindow(
    loadWindowState(userData),
    screen.getAllDisplays().map((d) => d.workArea),
    WINDOW_SIZE,
  );
  const w = (win = new BrowserWindow({
    ...mainWindowOptions(path.join(import.meta.dirname, '../preload/index.cjs')),
    ...place.bounds,
  }));
  w.once('ready-to-show', () => {
    if (place.maximized) w.maximize();
    w.show();
  });
  rememberPlace(w, userData);
  // The app never opens other windows or navigates away from its own UI.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('closed', () => (win = null));
  if (devServerUrl) void win.loadURL(devServerUrl);
  else void win.loadFile(path.join(import.meta.dirname, '../renderer/index.html'));
}

/** Saves the window's size and place (normal bounds, even while maximized) shortly after it moves, and on close. */
function rememberPlace(w: BrowserWindow, dir: string): void {
  let timer: NodeJS.Timeout | undefined;
  const save = () => {
    clearTimeout(timer);
    if (w.isDestroyed() || w.isFullScreen()) return;
    try {
      saveWindowState(dir, { bounds: w.getNormalBounds(), maximized: w.isMaximized() });
    } catch (err) {
      console.error('Could not save the window state:', err);
    }
  };
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(save, 500);
  };
  w.on('move', later);
  w.on('resize', later);
  w.on('maximize', later);
  w.on('unmaximize', later);
  w.on('close', save);
}

/** IPC only from our own UI (the dev server or the bundled page), never from anything else that might be loaded. */
function fromOwnUi(e: IpcMainInvokeEvent): boolean {
  const url = e.senderFrame?.url ?? '';
  return devServerUrl ? url.startsWith(devServerUrl) : url.startsWith('file://');
}

function handle<A extends unknown[], R>(channel: string, fn: (...args: A) => R | Promise<R>): void {
  ipcMain.handle(channel, (e, ...args: unknown[]) => {
    if (!fromOwnUi(e)) throw new Error('IPC from an unknown page');
    return fn(...(args as A));
  });
}

handle(IPC.getSnapshot, () => controller.snapshot());
handle(IPC.startChannel, (id: unknown) => controller.startChannel(id));
handle(IPC.stopChannel, (id: unknown) => controller.stopChannel(id));
handle(IPC.liveAction, (id: unknown, action: unknown) => controller.liveAction(id, action));
handle(IPC.saveChannel, (preset: unknown, mode: unknown) =>
  ['save', 'start', 'restart'].includes(mode as string)
    ? controller.saveChannel(preset, mode as SaveMode)
    : { ok: false, error: 'Unknown save mode.' },
);
handle(IPC.deleteChannel, (id: unknown) => controller.deleteChannel(id));
handle(IPC.setSettings, (patch: unknown) => controller.setSettings(patch));
handle(IPC.trustCa, () => controller.trustCa());
handle(IPC.untrustCa, () => controller.untrustCa());
handle(IPC.copyText, async (text: unknown) => {
  if (typeof text === 'string') await clipboard.writeText(text);
});

// Stop the streams and the server before quitting. (M4 adds the confirmation when channels are live.)
let closing = false;
app.on('will-quit', (e) => {
  if (closing) return;
  closing = true;
  e.preventDefault();
  void controller.close().finally(() => app.exit(0));
});

void app.whenReady().then(() => {
  createWindow();
  // The engine needs a moment (FFmpeg prepares the audio); the window shows its state meanwhile.
  void controller.init();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});
