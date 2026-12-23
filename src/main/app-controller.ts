// The app's model: the channels (presets), the app settings, and the engine, stream server and certificates that
// M1/M2 built, wired the way `yarn engine` (src/engine/cli.ts) wires them. The UI talks to it through IPC (index.ts)
// and sees it as an AppSnapshot. No Electron here, so it runs in unit tests.
//
// Persistence (presets and settings survive a restart) and the Keep awake PowerManager come in M4; until then both
// live in memory, starting with the "Default" channel. Nothing starts by itself (PLAN §2, Launch).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveFfmpegPaths, resolveMkcertPath } from '../engine/binaries.ts';
import { CertManager } from '../engine/certs.ts';
import type { ChannelRuntime } from '../engine/channel-runtime.ts';
import { Engine } from '../engine/engine.ts';
import type { PlayerAssets } from '../engine/player-assets.ts';
import { StreamServer, type StreamServerOptions } from '../engine/server.ts';
import { applySettingsPatch, defaultSettings } from '../shared/app-settings.ts';
import { defaultPreset, validatePreset, type ChannelPreset } from '../shared/channel-preset.ts';
import { timelineLog } from '../shared/format.ts';
import type { AppSettings, AppSnapshot, ChannelView, LiveView, LogEntry, Result, SaveMode } from '../shared/ipc.ts';
import { LIVE_ACTIONS, type LiveAction } from '../shared/live-state.ts';

/** How many event log lines the UI gets per channel (the design shows the last few). */
export const LOG_LINES = 3;
/** History kept per channel for stopped runs (started / stopped lines and the events of earlier runs). */
const HISTORY_LINES = 20;

export interface AppControllerOptions {
  /** FFmpeg, ffprobe and mkcert (vendor/ in dev, <resources>/vendor packaged). */
  vendorDir: string;
  /** The local CA and the HTTPS certificate: <userData>/tls, shared with `yarn engine`. */
  tlsDir: string;
  /** The test page and its libraries. */
  player?: PlayerAssets;
  appVersion: string;
  /** Initial channels; default: the "Default" channel. */
  presets?: ChannelPreset[];
  settings?: AppSettings;
  /** Off in tests that don't need HTTPS (no mkcert run). Default on. */
  https?: boolean;
  /** Overrides for the stream server (tests: network info, no network watch). */
  server?: Partial<Pick<StreamServerOptions, 'network' | 'watchMs' | 'portTries'>>;
  /** Called after anything the snapshot shows has changed. */
  onChange?: () => void;
  log?: (message: string) => void;
}

interface ChannelEntry {
  preset: ChannelPreset;
  starting: boolean;
  error: string | null;
  /** Lines from earlier runs and start/stop, oldest first. The running channel's events are added on the fly. */
  history: LogEntry[];
}

export class AppController {
  private readonly opts: AppControllerOptions;
  private readonly log: (message: string) => void;
  private readonly entries: ChannelEntry[];
  private settings: AppSettings;
  private engine: Engine | null = null;
  private server: StreamServer | null = null;
  private certs: CertManager | null = null;
  private serverError: string | null = null;
  private ffmpegVersion: string | null = null;
  private trusted: boolean | null = null;
  private trustBusy = false;

  constructor(opts: AppControllerOptions) {
    this.opts = opts;
    this.log = opts.log ?? ((m) => console.log(m));
    this.settings = opts.settings ?? defaultSettings();
    this.entries = (opts.presets ?? [defaultPreset('default', 'Default')]).map((preset) => ({
      preset,
      starting: false,
      error: null,
      history: [],
    }));
  }

  /** Prepares the engine (FFmpeg) and starts the stream server. Channels stay off. */
  async init(): Promise<void> {
    const { ffmpeg } = resolveFfmpegPaths(this.opts.vendorDir);
    this.ffmpegVersion = await readFfmpegVersion(ffmpeg);
    try {
      this.engine = await Engine.create({ ffmpeg, font: process.env.FONT_PATH, log: this.log });
    } catch (e) {
      this.serverError = `FFmpeg could not run (${ffmpeg}): ${(e as Error).message}`;
      this.log(this.serverError);
      this.changed();
      return;
    }
    if (this.opts.https !== false)
      this.certs = new CertManager({ mkcert: resolveMkcertPath(this.opts.vendorDir), dir: this.opts.tlsDir });
    await this.startServer();
    void this.refreshTrust();
  }

  private async startServer(): Promise<void> {
    if (!this.engine) return;
    try {
      this.server = await StreamServer.start({
        engine: this.engine,
        ports: this.settings.ports,
        certs: this.certs ?? undefined,
        player: this.opts.player,
        onNetworkChange: () => this.changed(),
        log: this.log,
        ...this.opts.server,
      });
      this.serverError = null;
    } catch (e) {
      this.server = null;
      this.serverError = `The stream server could not start: ${(e as Error).message}`;
      this.log(this.serverError);
    }
    this.changed();
  }

  private changed(): void {
    this.opts.onChange?.();
  }

  // ---------- channels

  private entry(id: unknown): ChannelEntry | undefined {
    return this.entries.find((e) => e.preset.id === id);
  }

  private runtime(id: string): ChannelRuntime | undefined {
    return this.engine?.channel(id);
  }

  private note(e: ChannelEntry, text: string): void {
    e.history.push({ at: this.now(), text });
    if (e.history.length > HISTORY_LINES) e.history.splice(0, e.history.length - HISTORY_LINES);
  }

  private now(): number {
    return this.engine?.now() ?? Date.now();
  }

  async startChannel(id: unknown): Promise<Result> {
    const e = this.entry(id);
    if (!e) return { ok: false, error: 'No such channel.' };
    if (!this.engine || !this.server) return { ok: false, error: this.serverError ?? 'The engine is not ready yet.' };
    if (this.runtime(e.preset.id) || e.starting) return { ok: true };
    e.starting = true;
    e.error = null;
    this.changed();
    try {
      // A copy: the stored preset can change (Save) while the channel runs with the one it started with.
      await this.engine.startChannel(structuredClone(e.preset));
      this.note(e, 'Channel started');
      return { ok: true };
    } catch (err) {
      e.error = `Could not start: ${(err as Error).message}`;
      return { ok: false, error: e.error };
    } finally {
      e.starting = false;
      this.changed();
    }
  }

  stopChannel(id: unknown): Result {
    const e = this.entry(id);
    if (!e) return { ok: false, error: 'No such channel.' };
    const rt = this.runtime(e.preset.id);
    if (!rt) return { ok: true };
    // Keep this run's events in the log after the runtime is gone.
    for (const line of timelineLog(rt.timeline.events, rt.timeline.segmentDuration)) e.history.push(line);
    this.engine!.stopChannel(e.preset.id);
    this.note(e, 'Channel stopped');
    this.changed();
    return { ok: true };
  }

  liveAction(id: unknown, action: unknown): Result {
    if (!LIVE_ACTIONS.includes(action as LiveAction)) return { ok: false, error: 'Unknown live control.' };
    const e = this.entry(id);
    const rt = e && this.runtime(e.preset.id);
    if (!rt) return { ok: false, error: 'The channel is not running.' };
    const r = rt.apply(action as LiveAction);
    this.changed();
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  }

  /**
   * Adds or updates a channel. A running channel keeps its stream settings until it restarts (the UI offers "Save and
   * restart" for those), but takes a new name at once.
   */
  async saveChannel(input: unknown, mode: SaveMode): Promise<Result> {
    const v = validatePreset(input);
    if (!v.ok) return { ok: false, error: v.errors.join('; ') };
    let e = this.entry(v.preset.id);
    if (e) e.preset = v.preset;
    else this.entries.push((e = { preset: v.preset, starting: false, error: null, history: [] }));
    // The name isn't part of the stream: a running channel takes a new name at once (e.g. /channels.json).
    const rt = this.runtime(e.preset.id);
    if (rt) rt.preset.name = v.preset.name;
    this.changed();
    if (mode === 'save') return { ok: true };
    if (mode === 'restart') this.stopChannel(e.preset.id);
    return this.startChannel(e.preset.id);
  }

  deleteChannel(id: unknown): Result {
    const i = this.entries.findIndex((e) => e.preset.id === id);
    if (i < 0) return { ok: false, error: 'No such channel.' };
    this.stopChannel(id);
    this.entries.splice(i, 1);
    this.changed();
    return { ok: true };
  }

  // ---------- settings and certificates

  async setSettings(patch: unknown): Promise<Result> {
    const r = applySettingsPatch(this.settings, patch);
    if (!r.ok) return r;
    const portsChanged =
      r.settings.ports.http !== this.settings.ports.http || r.settings.ports.https !== this.settings.ports.https;
    this.settings = r.settings;
    this.changed();
    if (portsChanged && this.engine) {
      // Rebind the listeners on the new ports; running channels go on (players need the new URLs).
      await this.server?.close();
      this.server = null;
      await this.startServer();
      if (!this.server) return { ok: false, error: this.serverError ?? 'The stream server could not start.' };
    }
    return { ok: true };
  }

  private async refreshTrust(): Promise<void> {
    if (!this.certs?.caPem()) return;
    try {
      this.trusted = await this.certs.isCaTrusted();
    } catch {
      this.trusted = null;
    }
    this.changed();
  }

  /** Trusts the local CA on this Mac (login keychain; macOS asks for the password). */
  trustCa(): Promise<Result> {
    return this.changeTrust(true);
  }

  untrustCa(): Promise<Result> {
    return this.changeTrust(false);
  }

  private async changeTrust(want: boolean): Promise<Result> {
    const certs = this.certs;
    if (!certs?.caPem()) return { ok: false, error: 'There is no local certificate yet (HTTPS is off).' };
    if (this.trustBusy) return { ok: false, error: 'A certificate change is already running.' };
    this.trustBusy = true;
    this.changed();
    try {
      this.trusted = want ? await certs.trustCa() : await certs.untrustCa();
      if (this.trusted !== want)
        return { ok: false, error: want ? 'macOS did not trust the certificate.' : 'The trust is still set.' };
      return { ok: true };
    } catch (e) {
      // Cancelling the password prompt lands here too.
      return { ok: false, error: (e as Error).message };
    } finally {
      this.trustBusy = false;
      this.changed();
    }
  }

  // ---------- snapshot

  private liveView(rt: ChannelRuntime): LiveView {
    const st = rt.state();
    const tl = rt.timeline;
    const now = this.now();
    const cur = tl.currentSeg(now);
    const onAirEvents = tl.events.filter((ev) => ev.seg <= cur);
    const lastGoLive = onAirEvents.findLast((ev) => ev.type === 'goLive');
    const lastOutage = onAirEvents.findLast((ev) => ev.type === 'outageStart');
    return {
      status: st.status,
      onAir: st.onAir,
      allowedActions: st.allowedActions,
      startedAt: rt.startedAtMs,
      liveSince: lastGoLive ? tl.segStartMs(lastGoLive.seg) : rt.startedAtMs,
      outageSince: st.onAir === 'outage' && lastOutage ? tl.segStartMs(lastOutage.seg) : null,
      players: st.players,
    };
  }

  private channelView(e: ChannelEntry): ChannelView {
    // While starting, the engine already holds the runtime, but its first segments (and codec strings) aren't there.
    const rt = e.starting ? undefined : this.runtime(e.preset.id);
    const lines = rt ? [...e.history, ...timelineLog(rt.timeline.events, rt.timeline.segmentDuration)] : e.history;
    return {
      preset: e.preset,
      run: e.starting ? 'starting' : rt ? 'on' : 'off',
      live: rt ? this.liveView(rt) : null,
      runningPreset: rt ? rt.preset : null,
      // Newest first; lines from the same moment (End closing an outage) in reverse log order.
      log: lines
        .map((l, i) => ({ l, i }))
        .sort((a, b) => b.l.at - a.l.at || b.i - a.i)
        .slice(0, LOG_LINES)
        .map((x) => x.l),
      error: e.error,
    };
  }

  snapshot(): AppSnapshot {
    const s = this.server;
    return {
      now: this.now(),
      channels: this.entries.map((e) => this.channelView(e)),
      server: {
        ready: s !== null,
        error: this.serverError,
        ports: s ? { http: s.ports.http, https: s.ports.https } : { http: this.settings.ports.http, https: null },
        hostname: s?.network.hostname ?? '',
        addresses: s?.network.addresses ?? [],
        httpsError: s ? s.httpsError : null,
      },
      settings: structuredClone(this.settings),
      ca: { name: this.certs?.caName() ?? null, trustedOnMac: this.trusted, busy: this.trustBusy },
      versions: { app: this.opts.appVersion, ffmpeg: this.ffmpegVersion },
    };
  }

  /** Whether any channel is running (M4: ⌘Q confirms then). */
  anyRunning(): boolean {
    return (this.engine?.channels().length ?? 0) > 0;
  }

  async close(): Promise<void> {
    await this.server?.close();
    this.server = null;
    this.engine?.close();
    this.engine = null;
  }
}

/** `9.1` from `ffmpeg version 9.1-https://www.martin-riedl.de Copyright …`; null if FFmpeg doesn't run. */
export async function readFfmpegVersion(ffmpeg: string): Promise<string | null> {
  try {
    const { stdout } = await promisify(execFile)(ffmpeg, ['-version'], { timeout: 10_000 });
    return parseFfmpegVersion(stdout);
  } catch {
    return null;
  }
}

export function parseFfmpegVersion(output: string): string | null {
  return /^ffmpeg version (\d+(?:\.\d+)*)/m.exec(output)?.[1] ?? null;
}
