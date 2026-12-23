/** App-wide constants shared by main and renderer. */
export const APP_NAME = 'Test Live';

/** Default stream ports (changeable in App settings). When one is taken, the server falls back to the next free one. */
export const DEFAULT_PORTS = { http: 7357, https: 7358 } as const;

/**
 * The app's preview marks its stream requests with this header (any value), so it doesn't count as a player
 * (so an open window doesn't keep the Mac awake). Lowercase, as Node presents request headers.
 */
export const PREVIEW_HEADER = 'x-test-live-preview';
