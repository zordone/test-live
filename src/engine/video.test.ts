import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_FONT } from './constants.ts';
import { Limiter } from './ffmpeg.ts';
import { codecOf, inspectMedia } from './mp4.ts';
import { FFMPEG } from './test-support.ts';
import { buildVideoCommand, programColor, renditionLabel, renderVideo, type VideoJob } from './video.ts';
import { RENDITION_LADDER } from '../shared/channel-preset.ts';

const r720 = RENDITION_LADDER[1];
const job = (over: Partial<VideoJob> = {}): VideoJob => ({
  rendition: r720,
  fps: 30,
  segmentDuration: 6,
  n: 12345,
  segStartMs: Date.parse('2026-12-22T14:32:06Z'),
  program: { number: 3, startSeg: 12300, elapsed: 270, total: 900, nextChangeSeg: 12450 },
  nextChangeMs: Date.parse('2026-12-22T14:45:00Z'),
  overlay: { clock: true, rendition: true, program: true, segment: true },
  font: '/System/Library/Fonts/Menlo.ttc',
  ...over,
});
const arg = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

describe('video command', () => {
  it('picks the background colour by program number', () => {
    expect(programColor(1)).toBe('#121E33');
    expect(programColor(6)).toBe('#20182D');
    expect(programColor(7)).toBe('#121E33');
    expect(renditionLabel(r720, 30)).toBe('720p · 3.5 Mbps · 30 fps');
  });

  it('renders a closed GOP with one IDR per segment at the declared bitrate', () => {
    const { args } = buildVideoCommand(job(), '/tmp/x');
    expect(arg(args, '-i')).toBe('color=c=0x2A1824:s=1280x720:r=30:d=6');
    expect(arg(args, '-g')).toBe('180');
    expect(arg(args, '-keyint_min')).toBe('180');
    expect(arg(args, '-sc_threshold')).toBe('0');
    expect(arg(args, '-frames:v')).toBe('180');
    expect(arg(args, '-b:v')).toBe('3500000');
    expect(arg(args, '-video_track_timescale')).toBe('90000');
    expect(arg(args, '-movflags')).toBe('+frag_keyframe+empty_moov+default_base_moof+skip_trailer');
    expect(args.at(-1)).toBe('pipe:1');
  });

  it('writes overlay text to files and keeps it out of the filter graph', () => {
    const { files, args } = buildVideoCommand(job(), '/tmp/x');
    expect(Object.keys(files).sort()).toEqual(['clock.txt', 'date.txt', 'program.txt', 'rendition.txt', 'segment.txt']);
    expect(files['rendition.txt']).toBe('720p · 3.5 Mbps · 30 fps');
    expect(files['segment.txt']).toBe('seg 12345');
    expect(files['program.txt']).toBe(
      'Program 3   %{eif:floor((t+270)/60):d:2}:%{eif:mod(floor(t+270),60):d:2} / 15:00   Next ' +
        files['program.txt']!.split('Next ')[1],
    );
    expect(files['clock.txt']).toMatch(/^%\{pts:hms24hh:\d+\.\d{3}\}$/);
    expect(files['date.txt']).toMatch(/UTC%\{pts:hms24hh:52326\.000\}$/);
    const graph = arg(args, '-filter_complex')!;
    expect(graph).toContain('textfile=/tmp/x/clock.txt');
    expect(graph).not.toContain('Program');
    expect(graph.match(/drawbox/g)).toHaveLength(2); // progress bar track + done part
  });

  it('follows the overlay toggles', () => {
    const none = buildVideoCommand(
      job({ overlay: { clock: false, rendition: false, program: false, segment: false } }),
      '/tmp/x',
    );
    expect(none.files).toEqual({});
    expect(arg(none.args, '-filter_complex')).toBe('[0:v]null[v]');
    const clockOnly = buildVideoCommand(
      job({ overlay: { clock: true, rendition: false, program: false, segment: false } }),
      '/tmp/x',
    );
    expect(Object.keys(clockOnly.files)).toEqual(['clock.txt', 'date.txt']);
  });

  it('renders a real segment: tfdt = N·d·90000, one frame per 1/fps, a stable init', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-video-test-'));
    try {
      const limiter = new Limiter(2);
      const small = { ...RENDITION_LADDER[3], id: '360p' as const };
      const [a, b] = await Promise.all([
        renderVideo(job({ rendition: small, segmentDuration: 2, font: DEFAULT_FONT }), FFMPEG, tmp, limiter),
        renderVideo(
          job({
            rendition: small,
            segmentDuration: 2,
            n: 12346,
            font: DEFAULT_FONT,
            program: { ...job().program, number: 4 },
          }),
          FFMPEG,
          tmp,
          limiter,
        ),
      ]);
      expect(inspectMedia(a.segment)).toEqual({ seq: 12346, tfdt: 12345n * 180000n, samples: 60, duration: 180000 });
      expect(inspectMedia(b.segment).tfdt).toBe(12346n * 180000n);
      expect(a.init.equals(b.init)).toBe(true); // byte-stable, whatever the content
      expect(a.cpuMs).toBeGreaterThan(0); // from -benchmark
      expect(codecOf(a.init)).toMatch(/^avc1\.42C01[EF]$/);
      expect(fs.readdirSync(tmp)).toEqual([]); // temp files cleaned up
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
