// Audio: AAC-LC stereo 48 kHz silence with a quiet beep at every program change, and only then.
//
// Encoding each segment separately would add AAC priming (1024 samples + an edit list) to every segment: gaps and
// clicks at the joins. Instead we encode once at start-up and splice pre-encoded frames:
//  - a steady-state silence frame, and
//  - one beep chunk, cut from a continuous encode of silence + beep + silence.
// Global AAC frame f covers media samples [f·1024, (f+1)·1024). Audio segment N holds the frames whose start falls in
// [N·d, (N+1)·d). The frame at the first audio frame of a program's first segment is chunk frame 0; the beep starts
// one frame later (chunk frame 1), 21–43 ms after the picture changes. With that one-frame margin the spliced stream
// decodes bit-identically to a continuous encode (checked by audio.test.ts). With no margin the onset smears: the
// beep's first frame needs MDCT overlap from the frame before it, which would be a plain silence frame.
import fs from 'node:fs/promises';
import path from 'node:path';
import { AAC_FRAME, AUDIO_BITRATE, AUDIO_RATE } from './constants.ts';
import { runBinary } from './ffmpeg.ts';
import { buildFragment, codecOf, splitInit, trackIdOf } from './mp4.ts';

export const BEEP = { hz: 1000, seconds: 0.05, amplitude: 0.15, fadeSeconds: 0.005 } as const;

export interface AudioAssets {
  init: Buffer;
  trackId: number;
  codec: string;
  /** Raw AAC payloads (no ADTS headers). */
  silence: Buffer;
  beep: Buffer[];
}

/** Splits an ADTS stream into raw AAC payloads. */
export function parseAdts(raw: Buffer): Buffer[] {
  const frames: Buffer[] = [];
  for (let off = 0; off + 7 <= raw.length;) {
    if (raw[off] !== 0xff || (raw[off + 1]! & 0xf0) !== 0xf0) throw new Error(`no ADTS sync at ${off}`);
    const len = ((raw[off + 3]! & 0x03) << 11) | (raw[off + 4]! << 3) | (raw[off + 5]! >> 5);
    const protectionAbsent = raw[off + 1]! & 0x01;
    frames.push(raw.subarray(off + (protectionAbsent ? 7 : 9), off + len));
    off += len;
  }
  return frames;
}

/** Wraps a raw AAC-LC payload (48 kHz, stereo) in an ADTS header. */
export function adtsFrame(payload: Buffer): Buffer {
  const len = payload.length + 7;
  const h = Buffer.alloc(7);
  h[0] = 0xff;
  h[1] = 0xf1; // MPEG-4, layer 0, no CRC
  h[2] = (1 << 6) | (3 << 2) | (2 >> 2); // profile LC (1), 48 kHz (index 3), channel config high bit
  h[3] = ((2 & 3) << 6) | (len >> 11);
  h[4] = (len >> 3) & 0xff;
  h[5] = ((len & 7) << 5) | 0x1f; // buffer fullness 0x7FF (VBR)
  h[6] = 0xfc;
  return Buffer.concat([h, payload]);
}

/** aevalsrc expression: silence with one beep starting at `t0` seconds (short fade in/out against clicks). */
export function beepExpression(t0: number): string {
  const { hz, seconds, amplitude, fadeSeconds } = BEEP;
  const x = `(t-${t0})`;
  return `if(between(t,${t0},${t0 + seconds}),${amplitude}*sin(2*PI*${hz}*${x})*min(1,min(${x},${seconds}-${x})/${fadeSeconds}),0)`;
}

/** Encodes `seconds` of stereo audio with a beep at input sample `beepSample` (0 = no beep) to ADTS. */
export async function encodeAdts(ffmpeg: string, seconds: number, beepSample: number | null): Promise<Buffer> {
  const expr = beepSample === null ? '0' : beepExpression(beepSample / AUDIO_RATE);
  const { stdout } = await runBinary(ffmpeg, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    `aevalsrc=exprs='${expr}':c=stereo:s=${AUDIO_RATE}:d=${seconds}`,
    '-c:a',
    'aac',
    '-b:a',
    String(AUDIO_BITRATE),
    '-f',
    'adts',
    'pipe:1',
  ]);
  return stdout;
}

/** Frame where the beep starts in the start-up encode (input samples), and the frame count before it. */
const LEAD_FRAMES = 32;

/**
 * Builds the silence frame, the beep chunk and the init segment (once per engine). FFmpeg's AAC encoder has one frame
 * of priming: encoded frame j decodes to input samples [(j−1)·1024, j·1024).
 */
export async function prepareAudio(ffmpeg: string, tmpDir: string): Promise<AudioAssets> {
  const beepSample = LEAD_FRAMES * AAC_FRAME;
  const frames = parseAdts(await encodeAdts(ffmpeg, beepSample / AUDIO_RATE + BEEP.seconds + 1, beepSample));
  const onset = LEAD_FRAMES + 1; // the encoded frame that decodes the beep's first samples
  const silence = frames[8]!;
  for (let j = 4; j < onset - 2; j++) {
    if (!frames[j]!.equals(silence)) throw new Error(`AAC silence is not steady (frame ${j})`);
  }
  // The chunk runs from one frame before the onset to the last frame with content; after it the encoder settles on a
  // (different but equally silent) steady-state frame.
  const tail = frames[frames.length - 4]!;
  let last = onset;
  for (let j = onset; j < frames.length - 4; j++) if (!frames[j]!.equals(tail)) last = j;
  const beep = frames.slice(onset - 1, last + 1);
  if (beep.length < 2 || beep.length > 12) throw new Error(`unexpected beep chunk length ${beep.length}`);

  // Init segment from a short fMP4 encode with the same settings and no edit list.
  const file = path.join(tmpDir, 'audio-init.mp4');
  await runBinary(ffmpeg, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    `anullsrc=r=${AUDIO_RATE}:cl=stereo`,
    '-t',
    '1',
    '-c:a',
    'aac',
    '-b:a',
    String(AUDIO_BITRATE),
    '-use_editlist',
    '0',
    '-movflags',
    '+frag_keyframe+empty_moov+default_base_moof+skip_trailer',
    '-f',
    'mp4',
    '-y',
    file,
  ]);
  const { init } = splitInit(await fs.readFile(file));
  await fs.rm(file, { force: true });
  return { init, trackId: trackIdOf(init), codec: codecOf(init), silence, beep };
}

/** The AAC frames of audio segment n: those whose start falls in [n·d, (n+1)·d). */
export function audioFrameRange(n: number, segmentDuration: number): { first: number; count: number } {
  const segSamples = segmentDuration * AUDIO_RATE;
  const first = Math.ceil((n * segSamples) / AAC_FRAME);
  const next = Math.ceil(((n + 1) * segSamples) / AAC_FRAME);
  return { first, count: next - first };
}

/** The segment whose audio holds global frame f. */
export function segmentOfFrame(f: number, segmentDuration: number): number {
  const segSamples = segmentDuration * AUDIO_RATE;
  // Frame f belongs to the segment where its start sample lies, rounded so ceil() in audioFrameRange agrees.
  let n = Math.floor((f * AAC_FRAME) / segSamples);
  while (audioFrameRange(n + 1, segmentDuration).first <= f) n++;
  while (audioFrameRange(n, segmentDuration).first > f) n--;
  return n;
}

/** First global frame of the beep (its onset) for a program starting at segment p. */
export function beepOnsetFrame(p: number, segmentDuration: number): number {
  return audioFrameRange(p, segmentDuration).first + 1;
}

/**
 * The payload of global frame f: a beep-chunk frame inside a beep window, else silence. `programStartsAt` comes from
 * the timeline, so a frame is a pure function of (frame index, event log).
 */
export function audioFrame(
  f: number,
  segmentDuration: number,
  assets: AudioAssets,
  programStartsAt: (n: number) => boolean,
): Buffer {
  const seg = segmentOfFrame(f, segmentDuration);
  // The chunk is far shorter than a segment, so only this segment's or the previous one's program start can reach f.
  for (const p of [seg, seg - 1]) {
    const k = f - audioFrameRange(p, segmentDuration).first;
    if (k >= 0 && k < assets.beep.length && programStartsAt(p)) return assets.beep[k]!;
  }
  return assets.silence;
}

/** Audio media segment n (CMAF fragment). tfdt = first frame × 1024. */
export function renderAudio(
  n: number,
  segmentDuration: number,
  assets: AudioAssets,
  programStartsAt: (n: number) => boolean,
): Buffer {
  const { first, count } = audioFrameRange(n, segmentDuration);
  const samples = Array.from({ length: count }, (_, i) => ({
    data: audioFrame(first + i, segmentDuration, assets, programStartsAt),
    duration: AAC_FRAME,
  }));
  return buildFragment(n + 1, assets.trackId, BigInt(first) * BigInt(AAC_FRAME), samples);
}
