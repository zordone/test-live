// Channel presets: what a channel is (its settings sheet in the UI). Shared by the engine, main and the UI, so it
// stays plain TypeScript without Node or DOM APIs.

/** The resolution ladder. Bitrates are only declared (flat content encodes far smaller). */
export const RENDITION_LADDER = [
  { id: '1080p', width: 1920, height: 1080, bitrate: 6_000_000 },
  { id: '720p', width: 1280, height: 720, bitrate: 3_500_000 },
  { id: '540p', width: 960, height: 540, bitrate: 2_000_000 },
  { id: '360p', width: 640, height: 360, bitrate: 800_000 },
] as const;

export type RenditionId = (typeof RENDITION_LADDER)[number]['id'];
export type Rendition = (typeof RENDITION_LADDER)[number];

export const SEGMENT_DURATIONS = [2, 4, 6, 10] as const;
export const FRAME_RATES = [25, 30, 50, 60] as const;
export type SegmentDuration = (typeof SEGMENT_DURATIONS)[number];
export type FrameRate = (typeof FRAME_RATES)[number];

/** DVR window when DVR is on: 5–60 min in 5 min steps (the settings slider). */
export const DVR_WINDOW_MINUTES = { min: 5, max: 60, step: 5, default: 30 } as const;
/** The live window when DVR is off. */
export const NO_DVR_WINDOW_SECONDS = 60;
/** The live window never holds fewer segments than this (players need some runway). */
export const MIN_WINDOW_SEGMENTS = 6;

/**
 * Burned-in overlay toggles (the "Burned-in info" chips of the channel settings design).
 * - clock: large local clock, plus date and UTC
 * - rendition: resolution, declared bitrate, frame rate
 * - program: `Program N`, `mm:ss / 15:00`, next change time, progress bar
 * - segment: the segment number
 */
export interface OverlayToggles {
  clock: boolean;
  rendition: boolean;
  program: boolean;
  segment: boolean;
}

export interface ChannelPreset {
  /** Stable generated id: the URL path segment (`/ch/<id>/…`), so renaming doesn't break URLs. */
  id: string;
  name: string;
  dvr: { enabled: boolean; windowMinutes: number };
  overlay: OverlayToggles;
  segmentDuration: SegmentDuration;
  frameRate: FrameRate;
  /** Subset of the ladder, kept in ladder order (top first). */
  renditions: RenditionId[];
}

export const CHANNEL_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const MAX_NAME_LENGTH = 60;

/** A new random channel id, e.g. `k3f9x2ma`. */
export function newChannelId(): string {
  return globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 8);
}

/** The "Default" channel created on first run; also the defaults for a new channel. */
export function defaultPreset(id: string = newChannelId(), name = 'Default'): ChannelPreset {
  return {
    id,
    name,
    dvr: { enabled: false, windowMinutes: DVR_WINDOW_MINUTES.default },
    // The design shows the segment number off by default; the rest of the overlay is on.
    overlay: { clock: true, rendition: true, program: true, segment: false },
    segmentDuration: 6,
    frameRate: 30,
    renditions: RENDITION_LADDER.map((r) => r.id),
  };
}

/** Window length in seconds and segments for a preset. */
export function windowSegments(p: Pick<ChannelPreset, 'dvr' | 'segmentDuration'>): number {
  const seconds = p.dvr.enabled ? p.dvr.windowMinutes * 60 : NO_DVR_WINDOW_SECONDS;
  return Math.max(MIN_WINDOW_SEGMENTS, Math.round(seconds / p.segmentDuration));
}

export function renditionsOf(p: Pick<ChannelPreset, 'renditions'>): Rendition[] {
  return RENDITION_LADDER.filter((r) => p.renditions.includes(r.id));
}

export type ValidationResult = { ok: true; preset: ChannelPreset } | { ok: false; errors: string[] };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Checks untrusted input (a stored file, an IPC message) and returns a clean preset or every problem found. */
export function validatePreset(input: unknown): ValidationResult {
  const errors: string[] = [];
  if (!isObject(input)) return { ok: false, errors: ['preset must be an object'] };
  const { id, name, dvr, overlay, segmentDuration, frameRate, renditions } = input;

  if (typeof id !== 'string' || !CHANNEL_ID_PATTERN.test(id))
    errors.push('id: lowercase letters, digits and "-", 1–40 characters');
  if (typeof name !== 'string' || name.trim() === '') errors.push('name: required');
  else if (name.trim().length > MAX_NAME_LENGTH) errors.push(`name: at most ${MAX_NAME_LENGTH} characters`);

  if (!isObject(dvr) || typeof dvr.enabled !== 'boolean') errors.push('dvr.enabled: must be true or false');
  const w = isObject(dvr) ? dvr.windowMinutes : undefined;
  const { min, max, step } = DVR_WINDOW_MINUTES;
  if (typeof w !== 'number' || !Number.isInteger(w) || w < min || w > max || w % step !== 0) {
    errors.push(`dvr.windowMinutes: ${min}–${max} in steps of ${step}`);
  }

  const toggles: (keyof OverlayToggles)[] = ['clock', 'rendition', 'program', 'segment'];
  if (!isObject(overlay) || toggles.some((k) => typeof overlay[k] !== 'boolean')) {
    errors.push(`overlay: ${toggles.join(', ')} must each be true or false`);
  }

  if (!SEGMENT_DURATIONS.includes(segmentDuration as SegmentDuration))
    errors.push(`segmentDuration: one of ${SEGMENT_DURATIONS.join(', ')}`);
  if (!FRAME_RATES.includes(frameRate as FrameRate)) errors.push(`frameRate: one of ${FRAME_RATES.join(', ')}`);

  const ids = RENDITION_LADDER.map((r) => r.id as string);
  if (!Array.isArray(renditions) || renditions.length === 0) errors.push('renditions: at least one');
  else if (renditions.some((r) => typeof r !== 'string' || !ids.includes(r)))
    errors.push(`renditions: only ${ids.join(', ')}`);
  else if (new Set(renditions).size !== renditions.length) errors.push('renditions: no duplicates');

  if (errors.length) return { ok: false, errors };
  const o = overlay as Record<keyof OverlayToggles, boolean>;
  const d = dvr as { enabled: boolean; windowMinutes: number };
  return {
    ok: true,
    preset: {
      id: id as string,
      name: (name as string).trim(),
      dvr: { enabled: d.enabled, windowMinutes: d.windowMinutes },
      overlay: { clock: o.clock, rendition: o.rendition, program: o.program, segment: o.segment },
      segmentDuration: segmentDuration as SegmentDuration,
      frameRate: frameRate as FrameRate,
      renditions: RENDITION_LADDER.filter((r) => (renditions as string[]).includes(r.id)).map((r) => r.id),
    },
  };
}

/** Whether two presets describe the same channel settings (e.g. saved vs running: "Restart to apply"). */
export function presetsEqual(a: ChannelPreset, b: ChannelPreset): boolean {
  return JSON.stringify(validatePreset(a)) === JSON.stringify(validatePreset(b));
}
