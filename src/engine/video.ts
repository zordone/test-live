// Video segments: FFmpeg renders a near-black background (colour per program) with the burned-in overlay, H.264
// (libx264 ultrafast, closed GOP, one IDR per segment). Every segment is rendered from t=0 and patched afterwards
// (tfdt, mfhd), so renders are independent and cacheable.
import fs from 'node:fs/promises';
import path from 'node:path';
import { PALETTE, VIDEO_TIMESCALE } from './constants.ts';
import { runBinary, type Limiter } from './ffmpeg.ts';
import { patchMedia, splitInit } from './mp4.ts';
import {
  drawtextLiteral,
  filterValue,
  localDate,
  mmss,
  secondsSinceLocalMidnight,
  secondsSinceUtcMidnight,
  shortClock,
} from './text.ts';
import type { OverlayToggles, Rendition } from '../shared/channel-preset.ts';
import type { ProgramInfo } from './timeline.ts';

export interface VideoJob {
  rendition: Rendition;
  fps: number;
  segmentDuration: number;
  /** Segment number. */
  n: number;
  segStartMs: number;
  program: ProgramInfo;
  nextChangeMs: number;
  overlay: OverlayToggles;
  font: string;
}

export function programColor(programNumber: number): string {
  const i = (((programNumber - 1) % PALETTE.length) + PALETTE.length) % PALETTE.length;
  return PALETTE[i]!;
}

export function renditionLabel(r: Rendition, fps: number): string {
  return `${r.id} · ${(r.bitrate / 1e6).toFixed(1)} Mbps · ${fps} fps`;
}

/**
 * The FFmpeg command for one segment. Returns the text files to write into `dir` and the arguments; the graph refers
 * to the text files by path (no overlay text inside the graph). Output: fragmented MP4 on stdout.
 */
export function buildVideoCommand(job: VideoJob, dir: string): { files: Record<string, string>; args: string[] } {
  const { rendition: r, fps, segmentDuration: d, overlay, program: prog } = job;
  const W = r.width;
  const H = r.height;
  const m = Math.round(H / 15);
  const big = Math.round(H / 10);
  const small = Math.round(H / 30);
  const files: Record<string, string> = {};
  const filters: string[] = [];
  const text = (name: string, content: string, size: number, x: string, y: string) => {
    files[name] = content;
    const file = filterValue(path.join(dir, name));
    filters.push(
      `drawtext=fontfile=${filterValue(job.font)}:textfile=${file}:fontsize=${size}:fontcolor=white:x=${x}:y=${y}`,
    );
  };

  if (overlay.clock) {
    // drawtext's pts clock: frame time + the local / UTC time of day at the segment start. hms24hh prints a sign slot
    // (a leading space), so the 13-character clock is moved left by one character.
    text(
      'clock.txt',
      `%{pts:hms24hh:${secondsSinceLocalMidnight(job.segStartMs).toFixed(3)}}`,
      big,
      `${m}-tw/13`,
      `${m}`,
    );
    text(
      'date.txt',
      `${drawtextLiteral(localDate(job.segStartMs))}   UTC%{pts:hms24hh:${secondsSinceUtcMidnight(job.segStartMs).toFixed(3)}}`,
      small,
      `${m}`,
      `${m + Math.round(big * 1.15)}`,
    );
  }
  if (overlay.rendition) text('rendition.txt', drawtextLiteral(renditionLabel(r, fps)), small, `w-tw-${m}`, `${m}`);
  if (overlay.segment) {
    const y = overlay.rendition ? m + Math.round(small * 1.6) : m;
    text('segment.txt', drawtextLiteral(`seg ${job.n}`), small, `w-tw-${m}`, `${y}`);
  }
  if (overlay.program) {
    // Per-frame "mm:ss / 15:00" via %{eif:…} (t = frame time within this segment). No ':' inside the expressions.
    const E = prog.elapsed;
    const elapsed = `%{eif:floor((t+${E})/60):d:2}:%{eif:mod(floor(t+${E}),60):d:2}`;
    text(
      'program.txt',
      `${drawtextLiteral(`Program ${prog.number}`)}   ${elapsed} / ${drawtextLiteral(`${mmss(prog.total)}   Next ${shortClock(job.nextChangeMs)}`)}`,
      small,
      `${m}`,
      `h-${Math.round(m * 1.9)}`,
    );
    const barW = W - 2 * m;
    const barH = Math.max(3, Math.round(H / 120));
    const done = Math.round(barW * Math.min(1, prog.elapsed / prog.total));
    filters.push(`drawbox=x=${m}:y=ih-${Math.round(m * 0.9)}:w=${barW}:h=${barH}:color=white@0.25:t=fill`);
    if (done > 0) filters.push(`drawbox=x=${m}:y=ih-${Math.round(m * 0.9)}:w=${done}:h=${barH}:color=white:t=fill`);
  }

  const frames = d * fps;
  const color = programColor(prog.number).replace('#', '0x');
  const graph = `[0:v]${filters.length ? filters.join(',') : 'null'}[v]`;
  const args = [
    '-hide_banner',
    '-loglevel',
    'info', // -benchmark reports at info level
    '-nostats',
    '-benchmark',
    '-f',
    'lavfi',
    '-i',
    `color=c=${color}:s=${W}x${H}:r=${fps}:d=${d}`,
    '-filter_complex',
    graph,
    '-map',
    '[v]',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-g',
    String(frames),
    '-keyint_min',
    String(frames),
    '-sc_threshold',
    '0',
    '-b:v',
    String(r.bitrate),
    '-maxrate',
    String(r.bitrate),
    '-bufsize',
    String(r.bitrate * 2),
    '-frames:v',
    String(frames),
    '-video_track_timescale',
    String(VIDEO_TIMESCALE),
    '-use_editlist',
    '0',
    '-movflags',
    '+frag_keyframe+empty_moov+default_base_moof+skip_trailer',
    '-f',
    'mp4',
    'pipe:1',
  ];
  return { files, args };
}

export interface VideoResult {
  init: Buffer;
  segment: Buffer;
  wallMs: number;
  /** FFmpeg's user CPU time (from -benchmark), if reported. */
  cpuMs: number | null;
}

export async function renderVideo(
  job: VideoJob,
  ffmpeg: string,
  tmpRoot: string,
  limiter: Limiter,
): Promise<VideoResult> {
  return limiter.run(async () => {
    const t0 = performance.now();
    const dir = await fs.mkdtemp(path.join(tmpRoot, `${job.rendition.id}-${job.n}-`));
    try {
      const { files, args } = buildVideoCommand(job, dir);
      await Promise.all(Object.entries(files).map(([name, content]) => fs.writeFile(path.join(dir, name), content)));
      const { stdout, stderr } = await runBinary(ffmpeg, args);
      const { init, media } = splitInit(stdout);
      const segment = patchMedia(media, job.n + 1, BigInt(job.n) * BigInt(job.segmentDuration * VIDEO_TIMESCALE));
      const cpu = /utime=([\d.]+)s/.exec(stderr);
      return { init, segment, wallMs: performance.now() - t0, cpuMs: cpu ? Number(cpu[1]) * 1000 : null };
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
}
