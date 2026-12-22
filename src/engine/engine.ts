// The engine: runs any number of channels at once, sharing the render limiter, the cache and the audio assets.
// Pure Node + FFmpeg (no Electron), so it runs headless: `yarn engine`, the integration checks, later the app.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prepareAudio, type AudioAssets } from './audio.ts';
import { SegmentCache } from './cache.ts';
import { ChannelRuntime, type EngineContext } from './channel-runtime.ts';
import { CACHE_BYTES, DEFAULT_FONT, MAX_PARALLEL_RENDERS } from './constants.ts';
import { Limiter } from './ffmpeg.ts';
import { validatePreset } from '../shared/channel-preset.ts';

export interface EngineOptions {
  ffmpeg: string;
  font?: string;
  cacheBytes?: number;
  maxParallelRenders?: number;
  /** Clock (ms since 1970); tests may inject one. */
  now?: () => number;
  log?: (message: string) => void;
}

export class Engine {
  private readonly ctx: EngineContext;
  private readonly running = new Map<string, ChannelRuntime>();

  private constructor(ctx: EngineContext) {
    this.ctx = ctx;
  }

  /** Checks FFmpeg and prepares the shared audio (a few FFmpeg runs, well under a second). */
  static async create(opts: EngineOptions): Promise<Engine> {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-live-'));
    let audio: AudioAssets;
    try {
      audio = await prepareAudio(opts.ffmpeg, tmpDir);
    } catch (e) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      throw e;
    }
    return new Engine({
      ffmpeg: opts.ffmpeg,
      font: opts.font ?? DEFAULT_FONT,
      tmpDir,
      limiter: new Limiter(opts.maxParallelRenders ?? MAX_PARALLEL_RENDERS),
      cache: new SegmentCache(opts.cacheBytes ?? CACHE_BYTES),
      audio,
      inits: new Map(),
      now: opts.now ?? Date.now,
      log: opts.log ?? ((m) => console.log(m)),
    });
  }

  now(): number {
    return this.ctx.now();
  }

  /** Starts a channel from a preset (validated). Resolves once its first segments are rendered. */
  async startChannel(input: unknown): Promise<ChannelRuntime> {
    const v = validatePreset(input);
    if (!v.ok) throw new Error(`invalid channel preset: ${v.errors.join('; ')}`);
    if (this.running.has(v.preset.id)) throw new Error(`channel ${v.preset.id} is already running`);
    const ch = new ChannelRuntime(v.preset, this.ctx);
    this.running.set(ch.id, ch);
    try {
      await ch.start();
    } catch (e) {
      ch.stop();
      this.running.delete(ch.id);
      throw e;
    }
    this.ctx.log(
      `[${ch.id}] started "${ch.preset.name}" (${ch.renditions.map((r) => r.id).join(', ')}, ${ch.preset.segmentDuration} s, ${ch.preset.frameRate} fps)`,
    );
    return ch;
  }

  stopChannel(id: string): boolean {
    const ch = this.running.get(id);
    if (!ch) return false;
    ch.stop();
    this.running.delete(id);
    this.ctx.log(`[${id}] stopped`);
    return true;
  }

  channel(id: string): ChannelRuntime | undefined {
    return this.running.get(id);
  }

  channels(): ChannelRuntime[] {
    return [...this.running.values()];
  }

  stats() {
    return {
      channels: this.running.size,
      renders: { active: this.ctx.limiter.active, waiting: this.ctx.limiter.waiting },
      cache: { entries: this.ctx.cache.count, bytes: this.ctx.cache.bytes, maxBytes: this.ctx.cache.maxBytes },
      perChannel: Object.fromEntries(this.channels().map((c) => [c.id, c.stats])),
    };
  }

  close(): void {
    for (const id of [...this.running.keys()]) this.stopChannel(id);
    fs.rmSync(this.ctx.tmpDir, { recursive: true, force: true });
  }
}
