// Text helpers for the burned-in overlay and the subtitles.
//
// Overlay text goes to FFmpeg through text files (drawtext `textfile=`), so the filter graph never contains it. Text
// files still go through drawtext's expansion: `\x` → x and `%{…}` expands. FFmpeg 9.1 fails on a bare `%`.

/** Literal text for a drawtext text file: escapes `\` and `%`. */
export function drawtextLiteral(s: string): string {
  return s.replace(/[\\%]/g, (c) => `\\${c}`);
}

/**
 * A value inside a filter graph option (e.g. a file path in `fontfile=`). Two levels of FFmpeg escaping: the option
 * value (`\ ' :`), then the graph description (`\ ' [ ] , ;`).
 */
export function filterValue(s: string): string {
  const level1 = s.replace(/[\\':]/g, (c) => `\\${c}`);
  return level1.replace(/[\\'[\],;]/g, (c) => `\\${c}`);
}

export const pad = (n: number, w = 2): string => String(n).padStart(w, '0');

/** `HH:MM:SS` in local time. */
export function localClock(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** `HH:MM`, or `HH:MM:SS` when the seconds aren't zero (local time). */
export function shortClock(ms: number): string {
  const full = localClock(ms);
  return new Date(ms).getSeconds() ? full : full.slice(0, 5);
}

/** `mm:ss` for a duration in seconds (minutes may exceed 59). */
export function mmss(sec: number): string {
  return `${pad(Math.floor(sec / 60))}:${pad(Math.floor(sec) % 60)}`;
}

/** Seconds since local midnight (for drawtext's `%{pts:hms24hh:OFFSET}` local clock). */
export function secondsSinceLocalMidnight(ms: number): number {
  const d = new Date(ms);
  return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() + d.getMilliseconds() / 1000;
}

/** Seconds since UTC midnight. */
export function secondsSinceUtcMidnight(ms: number): number {
  return (((ms % 86_400_000) + 86_400_000) % 86_400_000) / 1000;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** `Tue 2026-12-22` in local time. */
export function localDate(ms: number): string {
  const d = new Date(ms);
  return `${WEEKDAYS[d.getDay()]} ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** `HH:MM:SS.mmm` for a WebVTT cue time in seconds (cue times are segment-local, so they stay small). */
export function vttTime(s: number): string {
  const ms = Math.round(s * 1000);
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`;
}
