// JIT rendering: video segments via ffmpeg, audio from a pre-encoded periodic loop, subtitles as text.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { AAC_FRAME, AUDIO_RATE, FFMPEG, FONT, MAX_PARALLEL_RENDERS, TEXT_TIMESCALE, VIDEO_TIMESCALE, channel, epochMs, type Rendition } from './config.ts';
import { buildFragment, buildWvttInit, buildWvttSegment, parseBoxes, patchMedia, splitInit } from './mp4.ts';
import type { Timeline } from './timeline.ts';

const TMP = path.join(os.tmpdir(), 'testlive-poc');

// ---------- small concurrency limiter ----------
let running = 0;
const queue: (() => void)[] = [];
async function limited<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= MAX_PARALLEL_RENDERS) await new Promise<void>((r) => queue.push(r));
  running++;
  try { return await fn(); } finally { running--; queue.shift()?.(); }
}

function run(args: string[]): Promise<{ stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve({ stderr }) : reject(new Error(`ffmpeg exit ${code}: ${stderr.slice(-800)}`))));
  });
}

// ---------- stats ----------
export const stats = { video: { count: 0, totalMs: 0, maxMs: 0, cpuMs: 0, byRendition: {} as Record<string, { count: number; totalMs: number }> } };

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
export function localClock(ms: number) { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; }
function mmss(sec: number) { return `${pad(Math.floor(sec / 60))}:${pad(sec % 60)}`; }
function secondsSinceLocalMidnight(ms: number) { const d = new Date(ms); return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() + d.getMilliseconds() / 1000; }

// ---------- video ----------
export const videoInit: Record<string, Buffer> = {};

export async function renderVideo(r: Rendition, n: number, tl: Timeline): Promise<Buffer> {
  return limited(async () => {
    const t0 = performance.now();
    const prog = tl.program(n);
    const color = channel.palette[(prog.number - 1) % channel.palette.length].replace('#', '0x');
    const segStart = tl.segStartMs(n);
    const dir = path.join(TMP, `${r.id}-${n}-${process.hrtime.bigint()}`);
    await fs.mkdir(dir, { recursive: true });
    const H = r.height, W = r.width, m = Math.round(H / 15);
    const big = Math.round(H / 15), small = Math.round(H / 32);
    // Text goes through files: no filtergraph escaping, only drawtext expansion (%{...}). No literal '%' allowed.
    await fs.writeFile(path.join(dir, 'clock.txt'), `%{pts:hms24hh:${secondsSinceLocalMidnight(segStart).toFixed(3)}}`);
    await fs.writeFile(path.join(dir, 'info.txt'), `${r.label}  ${channel.fps} fps  seg ${n}`);
    // Per-frame "mm:ss / 15:00" via %{eif:...} (t = frame time within this segment). No ':' inside the expressions.
    const E = prog.elapsed;
    const nextMs = tl.segStartMs(prog.nextChangeSeg);
    await fs.writeFile(path.join(dir, 'prog.txt'),
      `Program ${prog.number}   %{eif:floor((t+${E})/60):d:2}:%{eif:mod(floor(t+${E}),60):d:2} / ${mmss(prog.total)}   Next ${new Date(nextMs).getSeconds() ? localClock(nextMs) : localClock(nextMs).slice(0, 5)}`);
    const barW = W - 2 * m, done = Math.round(barW * Math.min(1, prog.elapsed / prog.total));
    const dt = (file: string, size: number, x: string, y: string) => `drawtext=fontfile=${FONT}:textfile=${path.join(dir, file)}:fontsize=${size}:fontcolor=white:x=${x}:y=${y}`;
    const graph = [
      dt('clock.txt', big, `${m}`, `${m}`),
      dt('info.txt', small, `w-tw-${m}`, `${m}`),
      dt('prog.txt', small, `${m}`, `h-${Math.round(m * 1.9)}`),
      `drawbox=x=${m}:y=ih-${Math.round(m * 0.9)}:w=${barW}:h=${Math.max(3, Math.round(H / 120))}:color=white@0.25:t=fill`,
      ...(done > 0 ? [`drawbox=x=${m}:y=ih-${Math.round(m * 0.9)}:w=${done}:h=${Math.max(3, Math.round(H / 120))}:color=white:t=fill`] : []),
    ].join(',');
    await fs.writeFile(path.join(dir, 'fc.txt'), `[0:v]${graph}[v]`);
    const out = path.join(dir, 'out.mp4');
    const frames = channel.segDur * channel.fps;
    const { stderr } = await run(['-hide_banner', '-loglevel', 'info', '-nostats', '-benchmark',
      '-f', 'lavfi', '-i', `color=c=${color}:s=${W}x${H}:r=${channel.fps}:d=${channel.segDur}`,
      '-/filter_complex', path.join(dir, 'fc.txt'), '-map', '[v]',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-g', String(frames), '-keyint_min', String(frames), '-sc_threshold', '0',
      '-b:v', String(r.bitrate), '-maxrate', String(r.bitrate), '-bufsize', String(r.bitrate * 2),
      '-frames:v', String(frames), '-video_track_timescale', String(VIDEO_TIMESCALE), '-use_editlist', '0',
      '-movflags', '+frag_keyframe+empty_moov+default_base_moof+skip_trailer', '-f', 'mp4', '-y', out]);
    const buf = await fs.readFile(out);
    await fs.rm(dir, { recursive: true, force: true });
    const { init, media } = splitInit(buf);
    if (!videoInit[r.id]) videoInit[r.id] = init;
    else if (!videoInit[r.id].equals(init)) console.warn(`[warn] init segment for ${r.id} differs at seg ${n}`);
    // -output_ts_offset does not reach tfdt in fragmented MP4, so we set it ourselves.
    const seg = patchMedia(media, n + 1, BigInt(n) * BigInt(channel.segDur * VIDEO_TIMESCALE));
    const ms = performance.now() - t0;
    const cpu = /utime=([\d.]+)s/.exec(stderr);
    stats.video.count++; stats.video.totalMs += ms; stats.video.maxMs = Math.max(stats.video.maxMs, ms);
    if (cpu) stats.video.cpuMs += Number(cpu[1]) * 1000;
    const br = (stats.video.byRendition[r.id] ??= { count: 0, totalMs: 0 }); br.count++; br.totalMs += ms;
    return seg;
  });
}

/** Render one throwaway segment per rendition at startup so the init segments exist. */
export async function prepareVideoInit(tl: Timeline) {
  for (const r of channel.renditions) if (!videoInit[r.id]) await renderVideo(r, tl.currentSeg(), tl);
}

// ---------- audio: pre-encoded periodic loop ----------
// AAC has 1024-sample frames and ~1024 samples of encoder delay (priming). Encoding every segment separately
// would put priming silence + an edit list into each one, which breaks gapless playback at segment joins.
// Instead we encode ONE periodic signal (silence + a short beep every `beepEvery` s) whose period is a whole
// number of AAC frames: lcm(beepEvery*48000, 1024) samples. We encode 3 periods continuously and keep the
// middle one (steady-state frames, no priming), compensating the 1024-sample decoder delay.
// Audio segment N = the global AAC frames whose start falls inside [N*segDur, (N+1)*segDur), taken from the loop.
export const audio = { init: Buffer.alloc(0), loop: [] as Buffer[], loopFrames: 0 };

function gcd(a: number, b: number): number { return b ? gcd(b, a % b) : a; }

export async function prepareAudio() {
  const period = channel.beepEvery * AUDIO_RATE;
  const loopSamples = (period * AAC_FRAME) / gcd(period, AAC_FRAME);
  const loopFrames = loopSamples / AAC_FRAME;
  const loopSec = loopSamples / AUDIO_RATE;
  await fs.mkdir(TMP, { recursive: true });
  const src = `aevalsrc='if(lt(mod(t,${channel.beepEvery}),0.05),0.25*sin(2*PI*1000*t),0)|if(lt(mod(t,${channel.beepEvery}),0.05),0.25*sin(2*PI*1000*t),0)':s=${AUDIO_RATE}:d=${loopSec * 3}`;
  const adts = path.join(TMP, 'loop.aac');
  await run(['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', src, '-c:a', 'aac', '-b:a', '128k', '-f', 'adts', '-y', adts]);
  const raw = await fs.readFile(adts);
  const frames: Buffer[] = [];
  for (let off = 0; off + 7 <= raw.length;) {
    const len = ((raw[off + 3] & 0x03) << 11) | (raw[off + 4] << 3) | (raw[off + 5] >> 5);
    const protAbsent = raw[off + 1] & 0x01;
    frames.push(raw.subarray(off + (protAbsent ? 7 : 9), off + len));
    off += len;
  }
  // encoded frame j decodes to input samples [(j-1)*1024, j*1024): skip the priming frame.
  audio.loop = Array.from({ length: loopFrames }, (_, i) => frames[loopFrames + i + 1]);
  audio.loopFrames = loopFrames;
  // init segment from a short fMP4 encode with identical settings (no edit list).
  const mp4 = path.join(TMP, 'audio-init.mp4');
  await run(['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `anullsrc=r=${AUDIO_RATE}:cl=stereo`, '-t', '1', '-c:a', 'aac', '-b:a', '128k',
    '-use_editlist', '0', '-movflags', '+frag_keyframe+empty_moov+default_base_moof+skip_trailer', '-f', 'mp4', '-y', mp4]);
  audio.init = splitInit(await fs.readFile(mp4)).init;
  return { loopFrames, loopSec, totalEncodedFrames: frames.length };
}

export function audioFrameRange(n: number) {
  const segSamples = channel.segDur * AUDIO_RATE;
  const first = Math.ceil((n * segSamples) / AAC_FRAME);
  const next = Math.ceil(((n + 1) * segSamples) / AAC_FRAME);
  return { first, count: next - first };
}

export function renderAudio(n: number): Buffer {
  const { first, count } = audioFrameRange(n);
  const samples = Array.from({ length: count }, (_, i) => ({ data: audio.loop[(first + i) % audio.loopFrames], duration: AAC_FRAME }));
  return buildFragment(n + 1, trackIdOf(audio.init), BigInt(first) * BigInt(AAC_FRAME), samples);
}

function trackIdOf(init: Buffer) {
  const i = init.indexOf(Buffer.from('tkhd'));
  const version = init[i + 4];
  return init.readUInt32BE(i + 4 + 4 + (version === 1 ? 16 : 8));
}

// ---------- subtitles ----------
export function cueTexts(n: number, tl: Timeline, prefix: string) {
  const prog = tl.program(n);
  return Array.from({ length: channel.segDur }, (_, i) => `${prefix} ${localClock(tl.segStartMs(n) + i * 1000)} · Program ${prog.number}`);
}

const vttTime = (s: number) => `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(Math.floor(s) % 60)}.${pad(Math.round((s % 1) * 1000), 3)}`;

/** HLS WebVTT segment. Cue times are local to the segment; X-TIMESTAMP-MAP ties LOCAL 0 to the segment's media time. */
export function renderVtt(n: number, tl: Timeline, prefix: string) {
  const mpegts = (BigInt(n) * BigInt(channel.segDur * 90000)) % (1n << 33n);
  const lines = ['WEBVTT', `X-TIMESTAMP-MAP=MPEGTS:${mpegts},LOCAL:00:00:00.000`, ''];
  cueTexts(n, tl, prefix).forEach((t, i) => { lines.push(`${vttTime(i)} --> ${vttTime(i + 1)}`, t, ''); });
  return lines.join('\n');
}

export const wvttInit: Record<string, Buffer> = {};
export function wvttInitFor(lang3: string) { return (wvttInit[lang3] ??= buildWvttInit(lang3, TEXT_TIMESCALE)); }
export function renderWvtt(n: number, tl: Timeline, prefix: string) {
  return buildWvttSegment(n + 1, BigInt(n) * BigInt(channel.segDur * TEXT_TIMESCALE), cueTexts(n, tl, prefix).map((text) => ({ duration: 1000, text })));
}

export function codecOfInit(init: Buffer) {
  const i = init.indexOf(Buffer.from('avcC'));
  if (i < 0) return 'mp4a.40.2';
  return 'avc1.' + init.subarray(i + 5, i + 8).toString('hex').toUpperCase();
}

void parseBoxes; void epochMs;
