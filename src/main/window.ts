import type { BrowserWindowConstructorOptions } from 'electron';
import { APP_NAME } from '../shared/app-info.ts';

/**
 * Main window options. The renderer is sandboxed and isolated: it talks to main only through the preload script's
 * `window.testLive` (IPC).
 */
export const WINDOW_SIZE = { width: 1280, height: 820, minWidth: 960, minHeight: 640 };

/**
 * Where the traffic lights sit with the hidden title bar: centred in the sidebar's 52 px top strip, 20 px in. The
 * renderer keeps that strip (`--titlebar-h` in styles.css) free and draggable.
 */
export const TRAFFIC_LIGHTS = { x: 20, y: 19 };

export function mainWindowOptions(preload: string): BrowserWindowConstructorOptions {
  return {
    title: APP_NAME,
    ...WINDOW_SIZE,
    // No title bar: the UI runs to the top edge, the traffic lights float over the sidebar.
    titleBarStyle: 'hidden',
    trafficLightPosition: TRAFFIC_LIGHTS,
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
