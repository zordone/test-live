import { describe, expect, it } from 'vitest';
import { SUBTITLES } from './constants.ts';
import { inspectMedia } from './mp4.ts';
import { cueTexts, mpegtsOf, renderVtt, renderWvtt } from './subtitles.ts';

const en = SUBTITLES[0]!;
const hu = SUBTITLES[1]!;
// A local-time instant at a whole second, so cue texts are predictable in any time zone.
const start = new Date(2026, 11, 22, 14, 32, 7).getTime();

describe('subtitles', () => {
  it('has one cue per second: [EN] 14:32:07 · Program 3', () => {
    expect(cueTexts(en, { segmentDuration: 6, segStartMs: start, programNumber: 3 })).toEqual([
      '[EN] 14:32:07 · Program 3',
      '[EN] 14:32:08 · Program 3',
      '[EN] 14:32:09 · Program 3',
      '[EN] 14:32:10 · Program 3',
      '[EN] 14:32:11 · Program 3',
      '[EN] 14:32:12 · Program 3',
    ]);
    expect(cueTexts(hu, { segmentDuration: 2, segStartMs: start, programNumber: 1 })).toEqual([
      '[HU] 14:32:07 · Program 1',
      '[HU] 14:32:08 · Program 1',
    ]);
  });

  it('maps X-TIMESTAMP-MAP to the segment media time in 90 kHz, wrapped to 33 bits', () => {
    expect(mpegtsOf(0, 6)).toBe(0n);
    expect(mpegtsOf(10, 6)).toBe(5_400_000n);
    // 2^33 / 90000 s ≈ 26.5 h: segment 15907 (6 s) starts at 95442 s, still below the wrap; 15908 is past it.
    expect(mpegtsOf(15907, 6)).toBe(8_589_780_000n);
    expect(mpegtsOf(15908, 6)).toBe(15908n * 540_000n - 2n ** 33n);
    expect(mpegtsOf(15908, 6)).toBe(385_408n);
    // One full wrap later the value repeats.
    const perWrap = 2n ** 33n;
    expect(mpegtsOf(1_000_000, 2)).toBe((1_000_000n * 180_000n) % perWrap);
    expect(mpegtsOf(1_000_000, 2) < perWrap).toBe(true);
  });

  it('renders an HLS WebVTT segment with segment-local cue times', () => {
    const vtt = renderVtt(10, en, { segmentDuration: 2, segStartMs: start, programNumber: 3 });
    expect(vtt).toBe(
      [
        'WEBVTT',
        'X-TIMESTAMP-MAP=MPEGTS:1800000,LOCAL:00:00:00.000',
        '',
        '00:00:00.000 --> 00:00:01.000',
        '[EN] 14:32:07 · Program 3',
        '',
        '00:00:01.000 --> 00:00:02.000',
        '[EN] 14:32:08 · Program 3',
        '',
      ].join('\n'),
    );
  });

  it('renders a DASH wvtt segment: one 1 s sample per cue, tfdt = n·d in ms', () => {
    const seg = renderWvtt(12345, en, { segmentDuration: 6, segStartMs: start, programNumber: 3 });
    expect(inspectMedia(seg)).toEqual({ seq: 12346, tfdt: 12345n * 6000n, samples: 6, duration: 6000 });
    expect(seg.includes(Buffer.from('vttcpayl'.slice(0, 4)))).toBe(true);
    expect(seg.toString('utf8')).toContain('[EN] 14:32:12 · Program 3');
  });
});
