import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  adtsFrame,
  audioFrame,
  audioFrameRange,
  beepOnsetFrame,
  encodeAdts,
  parseAdts,
  prepareAudio,
  renderAudio,
  segmentOfFrame,
  type AudioAssets,
} from './audio.ts';
import { AAC_FRAME, AUDIO_RATE } from './constants.ts';
import { runBinary } from './ffmpeg.ts';
import { inspectMedia } from './mp4.ts';
import { FFMPEG } from './test-support.ts';

describe('audio frame math', () => {
  it('splits 6 s segments into 281/282 AAC frames that never drift', () => {
    expect(audioFrameRange(0, 6)).toEqual({ first: 0, count: 282 });
    expect(audioFrameRange(1, 6)).toEqual({ first: 282, count: 281 });
    let total = 0;
    for (let n = 0; n < 4; n++) total += audioFrameRange(n, 6).count;
    expect(total).toBe(1125); // 24 s = 1125 frames exactly
    for (let n = 0; n < 100; n++)
      expect(audioFrameRange(n + 1, 6).first).toBe(audioFrameRange(n, 6).first + audioFrameRange(n, 6).count);
  });

  it('finds the segment of a frame', () => {
    for (const d of [2, 4, 6, 10]) {
      for (let n = 1000; n < 1010; n++) {
        const { first, count } = audioFrameRange(n, d);
        expect(segmentOfFrame(first, d)).toBe(n);
        expect(segmentOfFrame(first + count - 1, d)).toBe(n);
      }
    }
  });

  it('puts the beep onset one frame after the first audio frame of the program (21–43 ms after the picture)', () => {
    for (let p = 100; p < 104; p++) {
      const onset = beepOnsetFrame(p, 6);
      const lateMs = ((onset * AAC_FRAME) / AUDIO_RATE - p * 6) * 1000;
      expect(lateMs).toBeGreaterThanOrEqual(21.3);
      expect(lateMs).toBeLessThan(43);
    }
  });
});

describe('audio splicing (needs FFmpeg)', () => {
  let assets: AudioAssets;
  let tmp: string;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-audio-test-'));
    assets = await prepareAudio(FFMPEG, tmp);
  });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('prepares an AAC-LC init segment, a silence frame and a short beep chunk', () => {
    expect(assets.codec).toBe('mp4a.40.2');
    expect(assets.init.includes(Buffer.from('edts'))).toBe(false); // no edit list, no priming offset
    expect(assets.beep.length).toBeGreaterThanOrEqual(2);
    expect(assets.beep.length).toBeLessThanOrEqual(8);
    expect(assets.beep.every((f) => !f.equals(assets.silence))).toBe(true);
  });

  /** Decodes an ADTS stream to raw float PCM. */
  async function decode(adts: Buffer): Promise<Buffer> {
    const file = path.join(tmp, `d-${Math.random().toString(36).slice(2)}.aac`);
    fs.writeFileSync(file, adts);
    const { stdout } = await runBinary(FFMPEG, ['-v', 'error', '-i', file, '-f', 'f32le', '-ac', '2', 'pipe:1']);
    return stdout;
  }

  it('decodes bit-identically to a continuous encode of the same signal (method of docs/spikes.md §2)', async () => {
    // Reference: a continuous encode with the beep at an arbitrary other frame-aligned position. Encoded frame j
    // decodes input [(j−1)·1024, j·1024), so the beep at input frame K starts in encoded frame K+1, and the chunk
    // (which starts one frame before the onset) belongs at frame K.
    const K = 57;
    const reference = parseAdts(await encodeAdts(FFMPEG, 2.5, K * AAC_FRAME));
    const spliced = reference.map((_, j) =>
      j >= K && j < K + assets.beep.length ? assets.beep[j - K]! : assets.silence,
    );
    const a = await decode(Buffer.concat(reference.map(adtsFrame)));
    const b = await decode(Buffer.concat(spliced.map(adtsFrame)));
    // Compare everything but the encoder's final flush frames.
    const bytes = (reference.length - 3) * AAC_FRAME * 2 * 4;
    const ra = a.subarray(0, bytes);
    const rb = b.subarray(0, bytes);
    let maxErr = 0;
    let peak = 0;
    for (let i = 0; i < ra.length; i += 4) {
      maxErr = Math.max(maxErr, Math.abs(ra.readFloatLE(i) - rb.readFloatLE(i)));
      peak = Math.max(peak, Math.abs(rb.readFloatLE(i)));
    }
    expect(peak).toBeGreaterThan(0.05); // the beep is there
    expect(maxErr).toBe(0);
  });

  it('beeps at program starts only, starting one frame after the segment start', () => {
    const programStarts = new Set([101]);
    const starts = (p: number) => programStarts.has(p);
    const onset = beepOnsetFrame(101, 6);
    expect(audioFrame(onset - 2, 6, assets, starts)).toBe(assets.silence);
    expect(audioFrame(onset - 1, 6, assets, starts)).toBe(assets.beep[0]);
    expect(audioFrame(onset, 6, assets, starts)).toBe(assets.beep[1]);
    expect(audioFrame(onset - 1 + assets.beep.length, 6, assets, starts)).toBe(assets.silence);
    expect(audioFrame(beepOnsetFrame(102, 6), 6, assets, starts)).toBe(assets.silence);
  });

  it('renders sample-contiguous fragments with tfdt = first frame × 1024', () => {
    const starts = () => false;
    const a = inspectMedia(renderAudio(100, 6, assets, starts));
    const b = inspectMedia(renderAudio(101, 6, assets, starts));
    expect(a.tfdt).toBe(BigInt(audioFrameRange(100, 6).first * 1024));
    expect(b.tfdt).toBe(a.tfdt + BigInt(a.duration));
    expect(a.seq).toBe(101);
  });

  it('decodes a whole fMP4 segment with the beep at the right time', async () => {
    const n = 101;
    const seg = renderAudio(n, 6, assets, (p) => p === n);
    const file = path.join(tmp, 'seg.mp4');
    fs.writeFileSync(file, Buffer.concat([assets.init, seg]));
    const { stdout } = await runBinary(FFMPEG, ['-v', 'error', '-i', file, '-f', 's16le', '-ac', '1', 'pipe:1']);
    let first = -1;
    for (let i = 0; i < stdout.length / 2; i++) {
      if (Math.abs(stdout.readInt16LE(i * 2)) > 200) {
        first = i;
        break;
      }
    }
    // The first audible sample: one frame into the segment's audio (the fade-in starts quietly).
    expect(first).toBeGreaterThanOrEqual(AAC_FRAME);
    expect(first).toBeLessThan(AAC_FRAME + 0.006 * AUDIO_RATE);
  });
});
