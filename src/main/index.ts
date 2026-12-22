import { app, BrowserWindow } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { resolveFfmpegPaths } from '../engine/binaries.ts';
import { vendorDir } from './paths.ts';
import { mainWindowOptions } from './window.ts';

function createWindow(): void {
  const win = new BrowserWindow(mainWindowOptions());
  win.once('ready-to-show', () => win.show());
  // The app never opens other windows or navigates away from its own UI.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  const devServerUrl = process.env.ELECTRON_RENDERER_URL;
  if (!app.isPackaged && devServerUrl) void win.loadURL(devServerUrl);
  else void win.loadFile(path.join(import.meta.dirname, '../renderer/index.html'));
}

function checkBinaries(): void {
  const { ffmpeg, ffprobe } = resolveFfmpegPaths(vendorDir());
  for (const file of [ffmpeg, ffprobe]) {
    // Proper error states in the UI come with M4; until then, say it in the log.
    if (!existsSync(file)) console.warn(`[test-live] missing binary: ${file} (run \`yarn fetch-binaries\`)`);
  }
}

void app.whenReady().then(() => {
  checkBinaries();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});
