// The main window's last size and position, kept in <userData>/window-state.json and restored at launch. Electron-free:
// main passes in the displays' work areas, so placing the window is a pure, tested function.
import fs from 'node:fs';
import path from 'node:path';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowState {
  /** The window's normal (not maximized) bounds, in global screen coordinates (DIP), across all displays. */
  bounds: Rect;
  maximized: boolean;
}

/** How much of the window's top edge must be on a screen for the saved place to count: enough to grab it. */
const MIN_VISIBLE = { width: 120, height: 40 };

export const WINDOW_STATE_FILE = 'window-state.json';

/**
 * Where the window opens: its saved place if the top of it is still on one of the screens (displays can be
 * unplugged or rearranged between launches), shrunk to fit that screen. Otherwise the default size, which Electron
 * centres on the primary screen.
 */
export function placeWindow(
  saved: WindowState | null,
  workAreas: Rect[],
  size: { width: number; height: number; minWidth: number; minHeight: number },
): { bounds: Partial<Rect> & { width: number; height: number }; maximized: boolean } {
  const fallback = { bounds: { width: size.width, height: size.height }, maximized: false };
  if (!saved) return fallback;
  const b = saved.bounds;
  const titleBar: Rect = { x: b.x, y: b.y, width: b.width, height: MIN_VISIBLE.height };
  const area = workAreas.find((a) => {
    const i = intersect(titleBar, a);
    return i !== null && i.width >= Math.min(MIN_VISIBLE.width, b.width) && i.height >= MIN_VISIBLE.height;
  });
  if (!area) return { ...fallback, maximized: saved.maximized };
  const width = clamp(b.width, size.minWidth, area.width);
  const height = clamp(b.height, size.minHeight, area.height);
  // Keep it inside the screen it is on (a resolution change can leave it hanging off the edge).
  const x = clamp(b.x, area.x, area.x + area.width - width);
  const y = clamp(b.y, area.y, area.y + area.height - height);
  return { bounds: { x, y, width, height }, maximized: saved.maximized };
}

function intersect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(v, Math.max(min, max)));
}

/** The saved state, or null if there is none or it doesn't make sense (a hand-edited or damaged file). */
export function loadWindowState(dir: string): WindowState | null {
  try {
    return parseWindowState(JSON.parse(fs.readFileSync(path.join(dir, WINDOW_STATE_FILE), 'utf8')));
  } catch {
    return null;
  }
}

export function parseWindowState(v: unknown): WindowState | null {
  if (typeof v !== 'object' || v === null) return null;
  const { bounds, maximized } = v as Record<string, unknown>;
  if (typeof bounds !== 'object' || bounds === null) return null;
  const r = bounds as Record<string, unknown>;
  const num = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : NaN);
  const [x, y, width, height] = [num(r.x), num(r.y), num(r.width), num(r.height)];
  if ([x, y, width, height].some(Number.isNaN) || width <= 0 || height <= 0) return null;
  return { bounds: { x, y, width, height }, maximized: maximized === true };
}

/** Saves the state (written to a temporary file first, so a crash never leaves half a file). */
export function saveWindowState(dir: string, state: WindowState): void {
  const file = path.join(dir, WINDOW_STATE_FILE);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2));
  fs.renameSync(`${file}.tmp`, file);
}
