import type { BrowserWindowConstructorOptions } from 'electron';
import { APP_NAME } from '../shared/app-info.ts';

/** Main window options. The renderer is sandboxed and isolated: it talks to main only through IPC (M3). */
export function mainWindowOptions(): BrowserWindowConstructorOptions {
  return {
    title: APP_NAME,
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: '#0e1117',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };
}
