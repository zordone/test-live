import type { BrowserWindowConstructorOptions } from 'electron';
import { APP_NAME } from '../shared/app-info.ts';

/**
 * Main window options. The renderer is sandboxed and isolated: it talks to main only through the preload script's
 * `window.testLive` (IPC).
 */
export function mainWindowOptions(preload: string): BrowserWindowConstructorOptions {
  return {
    title: APP_NAME,
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    show: false,
    // The design's background (Leyra dark forest green), so nothing flashes while the UI loads.
    backgroundColor: '#1D3028',
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };
}
