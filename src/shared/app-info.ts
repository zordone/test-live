/** App-wide constants shared by main and renderer. */
export const APP_NAME = 'Test Live';

/** Default stream ports (PLAN §2, App settings). From M2 the server falls back to the next free port. */
export const DEFAULT_PORTS = { http: 7357, https: 7358 } as const;

/**
 * The app's preview marks its stream requests with this header (any value), so it doesn't count as a player
 * (PLAN §2, "Players connected"). Lowercase, as Node presents request headers.
 */
export const PREVIEW_HEADER = 'x-test-live-preview';
