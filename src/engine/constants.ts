// Fixed media parameters (docs/engine.md, "How it works"). Not settings.

export const VIDEO_TIMESCALE = 90_000;
export const AUDIO_RATE = 48_000;
/** Samples per AAC-LC frame. */
export const AAC_FRAME = 1024;
export const AUDIO_BITRATE = 128_000;
export const TEXT_TIMESCALE = 1000;
/** WebVTT X-TIMESTAMP-MAP uses 33-bit MPEG-TS timestamps (90 kHz): they wrap after ~26.5 h. */
export const MPEGTS_WRAP = 2n ** 33n;

/** Programs are a fixed 15 min and auto-advance; "Program change now" ends one early. */
export const PROGRAM_SECONDS = 15 * 60;

/** Near-black program backgrounds, picked by program number. */
export const PALETTE = ['#121E33', '#172B1D', '#2A1824', '#2A2112', '#16262A', '#20182D'] as const;

export interface SubtitleTrack {
  code: string;
  lang3: string;
  name: string;
  prefix: string;
}
/** Always on, never default-selected. */
export const SUBTITLES: readonly SubtitleTrack[] = [
  { code: 'en', lang3: 'eng', name: 'English', prefix: '[EN]' },
  { code: 'hu', lang3: 'hun', name: 'Magyar', prefix: '[HU]' },
];

/** HLS DATERANGE class and DASH EventStream scheme for program markers. */
export const PROGRAM_MARKER_CLASS = 'test-live.program';
export const PROGRAM_MARKER_SCHEME = 'urn:test-live:program:2026';

/** A rendition counts as "requested" (worth pre-rendering) this long after a player last fetched it. */
export const PRERENDER_IDLE_MS = 30_000;
/** "Players connected": distinct IP + user agent that fetched within this period. */
export const PLAYER_ACTIVE_MS = 30_000;
/** Requests with this header come from the app's own preview and are not counted as players (shared with the UI). */
export { PREVIEW_HEADER } from '../shared/app-info.ts';

export const MAX_PARALLEL_RENDERS = 4;
export const CACHE_BYTES = 300 * 1024 * 1024;

/** Monospace, so the clock digits don't jitter. Present on every Mac. */
export const DEFAULT_FONT = '/System/Library/Fonts/Menlo.ttc';
