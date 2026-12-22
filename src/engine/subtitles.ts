// Subtitles: one cue per second, e.g. `[EN] 14:32:07 · Program 3`. The same cues go out twice: segmented WebVTT for
// HLS and wvtt-in-fMP4 for DASH.
import { MPEGTS_WRAP, TEXT_TIMESCALE, type SubtitleTrack } from './constants.ts';
import { buildWvttSegment } from './mp4.ts';
import { localClock, vttTime } from './text.ts';

export interface CueContext {
  segmentDuration: number;
  segStartMs: number;
  programNumber: number;
}

export function cueTexts(track: SubtitleTrack, c: CueContext): string[] {
  return Array.from(
    { length: c.segmentDuration },
    (_, i) => `${track.prefix} ${localClock(c.segStartMs + i * 1000)} · Program ${c.programNumber}`,
  );
}

/**
 * X-TIMESTAMP-MAP MPEGTS value for segment n: its media time in 90 kHz, wrapped to 33 bits like a real MPEG-TS
 * timestamp (players unwrap it against the video's timeline).
 */
export function mpegtsOf(n: number, segmentDuration: number): bigint {
  return (BigInt(n) * BigInt(segmentDuration) * 90_000n) % MPEGTS_WRAP;
}

/** HLS WebVTT segment. Cue times are segment-local; X-TIMESTAMP-MAP ties LOCAL 0 to the segment's media time. */
export function renderVtt(n: number, track: SubtitleTrack, c: CueContext): string {
  const lines = ['WEBVTT', `X-TIMESTAMP-MAP=MPEGTS:${mpegtsOf(n, c.segmentDuration)},LOCAL:00:00:00.000`, ''];
  cueTexts(track, c).forEach((text, i) => lines.push(`${vttTime(i)} --> ${vttTime(i + 1)}`, text, ''));
  return lines.join('\n');
}

/** DASH wvtt media segment: one 1 s sample per cue, tfdt = n·d in ms. */
export function renderWvtt(n: number, track: SubtitleTrack, c: CueContext): Buffer {
  const cues = cueTexts(track, c).map((text) => ({ duration: TEXT_TIMESCALE, text }));
  return buildWvttSegment(n + 1, BigInt(n) * BigInt(c.segmentDuration * TEXT_TIMESCALE), cues);
}
