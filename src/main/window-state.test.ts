import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadWindowState, parseWindowState, placeWindow, saveWindowState, type Rect } from './window-state.ts';

const SIZE = { width: 1280, height: 820, minWidth: 960, minHeight: 640 };
const LAPTOP: Rect = { x: 0, y: 25, width: 1512, height: 920 };
// An external screen above-right of the laptop (negative y, as macOS reports it).
const EXTERNAL: Rect = { x: 1512, y: -1415, width: 2560, height: 1415 };

describe('placeWindow', () => {
  it('uses the default size without a saved state', () => {
    expect(placeWindow(null, [LAPTOP], SIZE)).toEqual({ bounds: { width: 1280, height: 820 }, maximized: false });
  });

  it('restores the saved place, on any screen', () => {
    const onExternal = { bounds: { x: 2000, y: -1200, width: 1400, height: 900 }, maximized: false };
    expect(placeWindow(onExternal, [LAPTOP, EXTERNAL], SIZE)).toEqual(onExternal);
    const maximized = { bounds: { x: 100, y: 60, width: 1100, height: 700 }, maximized: true };
    expect(placeWindow(maximized, [LAPTOP], SIZE)).toEqual(maximized);
  });

  it('falls back to the primary screen when the saved screen is gone', () => {
    const onExternal = { bounds: { x: 2000, y: -1200, width: 1400, height: 900 }, maximized: false };
    expect(placeWindow(onExternal, [LAPTOP], SIZE)).toEqual({
      bounds: { width: 1280, height: 820 },
      maximized: false,
    });
  });

  it('needs the top of the window on a screen, not just a corner', () => {
    // Only the bottom 30 px reach the laptop: the title bar is off screen.
    const offTop = { bounds: { x: 100, y: -770, width: 1200, height: 800 }, maximized: false };
    expect(placeWindow(offTop, [LAPTOP], SIZE).bounds).toEqual({ width: 1280, height: 820 });
  });

  it('shrinks and moves a window that no longer fits its screen', () => {
    const big = { bounds: { x: 400, y: 25, width: 2400, height: 1400 }, maximized: false };
    expect(placeWindow(big, [LAPTOP], SIZE).bounds).toEqual({ x: 0, y: 25, width: 1512, height: 920 });
    const hanging = { bounds: { x: 1300, y: 300, width: 1000, height: 700 }, maximized: false };
    expect(placeWindow(hanging, [LAPTOP], SIZE).bounds).toEqual({ x: 512, y: 245, width: 1000, height: 700 });
  });
});

describe('window state file', () => {
  it('round-trips, and ignores damaged files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-win-'));
    try {
      expect(loadWindowState(dir)).toBeNull();
      const state = { bounds: { x: -1800, y: 40, width: 1300, height: 860 }, maximized: true };
      saveWindowState(dir, state);
      expect(loadWindowState(dir)).toEqual(state);
      fs.writeFileSync(path.join(dir, 'window-state.json'), '{"bounds":');
      expect(loadWindowState(dir)).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('accepts only sensible values', () => {
    expect(parseWindowState({ bounds: { x: 1, y: 2, width: 3, height: 4 } })).toEqual({
      bounds: { x: 1, y: 2, width: 3, height: 4 },
      maximized: false,
    });
    expect(parseWindowState({ bounds: { x: 1, y: 2, width: 0, height: 4 } })).toBeNull();
    expect(parseWindowState({ bounds: { x: '1', y: 2, width: 3, height: 4 } })).toBeNull();
    expect(parseWindowState(null)).toBeNull();
  });
});
