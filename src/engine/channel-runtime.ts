// One running channel: its timeline and event log, the renders behind its URLs, and the live-edge pre-render.
import { renderAudio, type AudioAssets } from './audio.ts';
import { PRERENDER_IDLE_MS, SUBTITLES, TEXT_TIMESCALE } from './constants.ts';
import { dashMpd, segmentFromTime } from './dash.ts';
import type { Limiter } from './ffmpeg.ts';
import { hlsMaster, hlsMedia } from './hls.ts';
import { buildWvttInit, codecOf } from './mp4.ts';
import { PlayerTracker } from './players.ts';
import { renderVtt, renderWvtt } from './subtitles.ts';
import { epochFor, Timeline, type ProgramInfo, type TimelineEvent } from './timeline.ts';
import { renderVideo, type VideoJob } from './video.ts';
import type { SegmentCache } from './cache.ts';
import { renditionsOf, windowSegments, type ChannelPreset, type Rendition } from '../shared/channel-preset.ts';
import { allowedActions, type LiveAction, type LiveStatus } from '../shared/live-state.ts';

/** What every channel shares, owned by the Engine. */
export interface EngineContext {
  ffmpeg: string;
  font: string;
  tmpDir: string;
  limiter: Limiter;
  cache: SegmentCache;
  audio: AudioAssets;
  /**
   * Init segments by encode parameters (video) or language (wvtt): identical for every channel with the same
   * rendition, frame rate and segment duration, so they are shared.
   */
  inits: Map<string, Buffer>;
  now: () => number;
  log: (message: string) => void;
}

export interface RenderStats {
  count: number;
  totalMs: number;
  maxMs: number;
  cpuMs: number;
}

export interface ChannelStats {
  renders: Record<string, RenderStats>;
  segment404: number;
  segment410: number;
  /** Renders whose init segment differed from the stored one (should stay 0: inits are byte-stable). */
  initMismatches: number;
  /** Video renders that failed (FFmpeg errors), and the last failure. */
  renderFailures: number;
  lastRenderFailure: { atMs: number; message: string } | null;
}

export interface ChannelState {
  id: string;
  name: string;
  preset: ChannelPreset;
  /** After every scheduled event: what the live controls act on. */
  status: LiveStatus;
  /** What is on air right now (scheduled events not yet reached don't count). */
  onAir: LiveStatus;
  allowedActions: LiveAction[];
  now: string;
  startedAt: string;
  epoch: string;
  segmentDuration: number;
  windowSegments: number;
  currentSeg: number;
  liveEdge: number;
  windowStart: number;
  nextBoundary: number;
  maxCommitted: number;
  program: ProgramInfo;
  events: readonly TimelineEvent[];
  players: number;
}

export type SegmentResult =
  | { status: 200; body: Buffer; type: 'video' | 'audio' | 'text'; renderMs?: number }
  | { status: 404 | 410; reason: string };

/** Track ids in URLs: a rendition id (`720p`), `audio`, or `sub_<code>`. */
export type Track =
  | { kind: 'video'; rendition: Rendition }
  | { kind: 'audio' }
  | { kind: 'sub'; code: string; lang3: string; prefix: string; name: string };

let generation = 0;

export class ChannelRuntime {
  readonly preset: ChannelPreset;
  readonly renditions: readonly Rendition[];
  readonly timeline: Timeline;
  readonly startedAtMs: number;
  readonly players = new PlayerTracker();
  readonly stats: ChannelStats = {
    renders: {},
    segment404: 0,
    segment410: 0,
    initMismatches: 0,
    renderFailures: 0,
    lastRenderFailure: null,
  };
  private readonly ctx: EngineContext;
  private readonly keyPrefix: string;
  private readonly lastRequested = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private lastPrerendered = -Infinity;

  constructor(preset: ChannelPreset, ctx: EngineContext) {
    this.preset = preset;
    this.ctx = ctx;
    this.renditions = renditionsOf(preset);
    this.startedAtMs = ctx.now();
    this.timeline = new Timeline({
      segmentDuration: preset.segmentDuration,
      windowSegments: windowSegments(preset),
      epochMs: epochFor(this.startedAtMs),
    });
    this.keyPrefix = `${preset.id}#${++generation}/`;
  }

  get id(): string {
    return this.preset.id;
  }

  /**
   * Renders the newest complete segment of every rendition: its init segment gives the codec strings the manifests
   * need, and the segment itself is what a player joining now fetches first.
   */
  async start(): Promise<void> {
    const edge = this.timeline.liveEdge(this.ctx.now());
    await Promise.all(this.renditions.map((r) => this.videoSegment(r, edge)));
    this.timer = setInterval(() => this.tick(), 250);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.ctx.cache.deletePrefix(this.keyPrefix);
  }

  // ---------- live controls

  apply(action: LiveAction, at?: number) {
    const r = this.timeline.apply(action, this.ctx.now(), at);
    if (r.ok)
      this.ctx.log(
        `[${this.id}] ${r.events.map((e) => `${e.type}@${e.seg}${e.program ? ` (Program ${e.program})` : ''}`).join(', ')}`,
      );
    return r;
  }

  state(): ChannelState {
    const now = this.ctx.now();
    const tl = this.timeline;
    const edge = tl.liveEdge(now);
    const status = tl.status();
    return {
      id: this.id,
      name: this.preset.name,
      preset: this.preset,
      status,
      onAir: tl.effectiveStatus(now),
      allowedActions: allowedActions(status),
      now: new Date(now).toISOString(),
      startedAt: new Date(this.startedAtMs).toISOString(),
      epoch: new Date(tl.epochMs).toISOString(),
      segmentDuration: tl.segmentDuration,
      windowSegments: tl.windowSegments,
      currentSeg: tl.currentSeg(now),
      liveEdge: edge,
      windowStart: tl.windowStart(now),
      nextBoundary: tl.nextBoundary(now),
      maxCommitted: tl.maxCommitted,
      program: tl.program(Math.max(edge, 0)),
      events: tl.events,
      players: this.players.count(now),
    };
  }

  // ---------- tracks and manifests

  track(id: string): Track | null {
    const rendition = this.renditions.find((r) => r.id === id);
    if (rendition) return { kind: 'video', rendition };
    if (id === 'audio') return { kind: 'audio' };
    const sub = SUBTITLES.find((s) => `sub_${s.code}` === id);
    return sub ? { kind: 'sub', ...sub } : null;
  }

  private videoCodecs(): Record<string, string> {
    return Object.fromEntries(this.renditions.map((r) => [r.id, this.videoCodec(r)]));
  }

  private videoCodec(r: Rendition): string {
    const init = this.ctx.inits.get(this.initKey(r));
    if (!init) throw new Error(`no init segment yet for ${r.id}`);
    return codecOf(init);
  }

  masterPlaylist(): string {
    return hlsMaster({
      renditions: this.renditions,
      fps: this.preset.frameRate,
      videoCodecs: this.videoCodecs(),
      audioCodec: this.ctx.audio.codec,
    });
  }

  mediaPlaylist(trackId: string): string | null {
    const t = this.track(trackId);
    if (!t) return null;
    const now = this.ctx.now();
    if (t.kind === 'video') this.lastRequested.set(t.rendition.id, now);
    const kind =
      t.kind === 'video'
        ? { kind: 'video' as const, id: t.rendition.id }
        : t.kind === 'audio'
          ? { kind: 'audio' as const }
          : { kind: 'sub' as const, code: t.code };
    return hlsMedia(this.timeline, kind, now);
  }

  mpd(timeUrl: string): string {
    return dashMpd(
      this.timeline,
      {
        renditions: this.renditions,
        fps: this.preset.frameRate,
        videoCodecs: this.videoCodecs(),
        audioCodec: this.ctx.audio.codec,
        timeUrl,
      },
      this.ctx.now(),
    );
  }

  initSegment(trackId: string): { body: Buffer; type: 'video' | 'audio' | 'text' } | null {
    const t = this.track(trackId);
    if (!t) return null;
    if (t.kind === 'audio') return { body: this.ctx.audio.init, type: 'audio' };
    if (t.kind === 'sub') {
      const key = `wvtt-init/${t.lang3}`;
      let init = this.ctx.inits.get(key);
      if (!init) this.ctx.inits.set(key, (init = buildWvttInit(t.lang3, TEXT_TIMESCALE)));
      return { body: init, type: 'text' };
    }
    const init = this.ctx.inits.get(this.initKey(t.rendition));
    return init ? { body: init, type: 'video' } : null;
  }

  /** Segment number for a DASH `$Time$` URL, or null if it isn't a segment start. */
  segmentFromTime(trackId: string, t: number): number | null {
    const track = this.track(trackId);
    if (!track) return null;
    return segmentFromTime(track.kind === 'sub' ? 'text' : track.kind, t, this.timeline.segmentDuration);
  }

  /** A media segment (`.m4s` for every track; `.vtt` for subtitles in HLS). Rendered on demand, then cached. */
  async segment(trackId: string, n: number, ext: 'm4s' | 'vtt'): Promise<SegmentResult | null> {
    const t = this.track(trackId);
    if (!t || (ext === 'vtt' && t.kind !== 'sub')) return null;
    const now = this.ctx.now();
    const status = this.timeline.segmentStatus(n, now);
    if (status !== 200) {
      if (status === 404) this.stats.segment404++;
      else this.stats.segment410++;
      return { status, reason: status === 410 ? 'gone (outside the time-shift window)' : 'not available' };
    }
    const tl = this.timeline;
    const d = tl.segmentDuration;
    if (t.kind === 'video') {
      this.lastRequested.set(t.rendition.id, now);
      const t0 = performance.now();
      const body = await this.videoSegment(t.rendition, n);
      // A DVR viewer moves forward: warm the next segment too.
      if (n + 1 <= tl.liveEdge(now) && tl.exists(n + 1)) this.prerender(t.rendition, n + 1);
      return { status: 200, body, type: 'video', renderMs: performance.now() - t0 };
    }
    tl.commit(n);
    if (t.kind === 'audio') {
      const body = await this.ctx.cache.get(this.key('audio', n), () =>
        renderAudio(n, d, this.ctx.audio, (p) => tl.programStartsAt(p)),
      );
      return { status: 200, body, type: 'audio' };
    }
    const cue = { segmentDuration: d, segStartMs: tl.segStartMs(n), programNumber: tl.program(n).number };
    const body =
      ext === 'vtt'
        ? await this.ctx.cache.get(this.key(`vtt_${t.code}`, n), () => Buffer.from(renderVtt(n, t, cue)))
        : await this.ctx.cache.get(this.key(`wvtt_${t.code}`, n), () => renderWvtt(n, t, cue));
    return { status: 200, body, type: 'text' };
  }

  // ---------- rendering

  private key(track: string, n: number): string {
    return `${this.keyPrefix}${track}/${n}`;
  }

  private initKey(r: Rendition): string {
    return `${r.id}@${this.preset.frameRate}fps/${this.preset.segmentDuration}s`;
  }

  private videoSegment(r: Rendition, n: number): Promise<Buffer> {
    const tl = this.timeline;
    tl.commit(n);
    return this.ctx.cache.get(this.key(r.id, n), async () => {
      const program = tl.program(n);
      const job: VideoJob = {
        rendition: r,
        fps: this.preset.frameRate,
        segmentDuration: tl.segmentDuration,
        n,
        segStartMs: tl.segStartMs(n),
        program,
        nextChangeMs: tl.segStartMs(program.nextChangeSeg),
        overlay: this.preset.overlay,
        font: this.ctx.font,
      };
      let res: Awaited<ReturnType<typeof renderVideo>>;
      try {
        res = await renderVideo(job, this.ctx.ffmpeg, this.ctx.tmpDir, this.ctx.limiter);
      } catch (e) {
        // Kept for the app, which shows a channel whose segments fail to render.
        this.stats.renderFailures++;
        this.stats.lastRenderFailure = { atMs: this.ctx.now(), message: (e as Error).message };
        throw e;
      }
      const initKey = this.initKey(r);
      const known = this.ctx.inits.get(initKey);
      if (!known) this.ctx.inits.set(initKey, res.init);
      else if (!known.equals(res.init)) {
        this.stats.initMismatches++;
        this.ctx.log(`[${this.id}] warning: init segment for ${r.id} differs at segment ${n}`);
      }
      const s = (this.stats.renders[r.id] ??= { count: 0, totalMs: 0, maxMs: 0, cpuMs: 0 });
      s.count++;
      s.totalMs += res.wallMs;
      s.maxMs = Math.max(s.maxMs, res.wallMs);
      s.cpuMs += res.cpuMs ?? 0;
      return res.segment;
    });
  }

  private prerender(r: Rendition, n: number): void {
    this.videoSegment(r, n).catch((e: unknown) =>
      this.ctx.log(`[${this.id}] pre-render ${r.id}/${n} failed: ${(e as Error).message}`),
    );
  }

  /**
   * Live-edge pre-render: when a new segment starts "in production", render it for every rendition a player fetched
   * in the last 30 s, so it's a cache hit when it becomes available. This commits it: events land one later.
   */
  private tick(): void {
    const now = this.ctx.now();
    const cur = this.timeline.currentSeg(now);
    if (cur === this.lastPrerendered) return;
    this.lastPrerendered = cur;
    if (!this.timeline.exists(cur)) return;
    for (const r of this.renditions) {
      if (now - (this.lastRequested.get(r.id) ?? -Infinity) <= PRERENDER_IDLE_MS) this.prerender(r, cur);
    }
  }
}
