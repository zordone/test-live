// The app's model: the channels (presets), the app settings, and the engine, stream server and certificates
// (src/engine/), wired the way `yarn engine` (src/engine/cli.ts) wires them. The UI talks to it through IPC (index.ts)
// and sees it as an AppSnapshot. No Electron here, so it runs in unit tests.
//
// Main loads the channels and settings (src/main/store.ts), hands them in, and saves them on `onStateChange`. Keep
// awake is decided here (src/main/keep-awake.ts) and applied through an injected blocker (main: powerSaveBlocker).
// Nothing starts by itself (docs/app.md, "Lifecycle").
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { resolveFfmpegPaths, resolveMkcertPath } from '../engine/binaries.ts';
import { CertManager } from '../engine/certs.ts';
import type { ChannelRuntime } from '../engine/channel-runtime.ts';
import { Engine } from '../engine/engine.ts';
import { FfmpegError } from '../engine/ffmpeg.ts';
import type { PlayerAssets } from '../engine/player-assets.ts';
import { NoFreePortError, StreamServer, type StreamServerOptions } from '../engine/server.ts';
import { applySettingsPatch, defaultSettings } from '../shared/app-settings.ts';
import { defaultPreset, validatePreset, type ChannelPreset } from '../shared/channel-preset.ts';
import { timelineLog } from '../shared/format.ts';
import type {
  AppProblem,
  AppSettings,
  AppSnapshot,
  ChannelView,
  LiveView,
  LogEntry,
  Result,
  SaveMode,
} from '../shared/ipc.ts';
import { LIVE_ACTIONS, type LiveAction } from '../shared/live-state.ts';
import { KeepAwake, type Activity, type Blocker } from './keep-awake.ts';
import type { StoredState } from './store.ts';

/** How many event log lines the UI gets per channel (the design shows the last few). */
export const LOG_LINES = 3;
/** History kept per channel for stopped runs (started / stopped lines and the events of earlier runs). */
const HISTORY_LINES = 20;
/** How long a failed segment render shows on its channel. */
export const RENDER_ERROR_MS = 30_000;

export interface AppControllerOptions {
  /** FFmpeg, ffprobe and mkcert (vendor/ in dev, <resources>/vendor packaged). */
  vendorDir: string;
  /** The local CA and the HTTPS certificate: <userData>/tls, shared with `yarn engine`. */
  tlsDir: string;
  /** The test page and its libraries. */
  player?: PlayerAssets;
  appVersion: string;
  /** Packaged app (vs. the repo): changes what the error messages tell the user to do. */
  packaged?: boolean;
  /** Initial channels; default: the "Default" channel. */
  presets?: ChannelPreset[];
  settings?: AppSettings;
  /** Called after the channels or the settings changed (not on live events): main saves them. */
  onStateChange?: (state: StoredState) => void;
  /** Keep Mac awake: holds the Mac awake through this blocker per the setting. Off when not given (tests). */
  keepAwake?: { blocker: Blocker; idleMs?: number };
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
  private problem: AppProblem | null = null;
  private ffmpegVersion: string | null = null;
  private trusted: boolean | null = null;
  private trustBusy = false;
  private retrying: Promise<Result> | null = null;
  private readonly keepAwake: KeepAwake | null;
  private awakeTimer: NodeJS.Timeout | null = null;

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
    this.keepAwake = opts.keepAwake
      ? new KeepAwake({ blocker: opts.keepAwake.blocker, idleMs: opts.keepAwake.idleMs, now: () => this.now() })
      : null;
  }

  /** Prepares the engine (FFmpeg) and starts the stream server. Channels stay off. */
  async init(): Promise<void> {
    if (this.keepAwake && !this.awakeTimer)
      // Players come and go without a change the controller sees: look once a second.
      this.awakeTimer = setInterval(() => this.updateKeepAwake(), 1000).unref();
    await this.startEngine();
    if (!this.engine) return;
    if (this.opts.https !== false)
      this.certs = new CertManager({ mkcert: resolveMkcertPath(this.opts.vendorDir), dir: this.opts.tlsDir });
    await this.startServer();
    void this.refreshTrust();
  }

  private async startEngine(): Promise<void> {
    const ffmpegPath = resolveFfmpegPaths(this.opts.vendorDir).ffmpeg;
    if (!isExecutable(ffmpegPath)) {
      this.setProblem({
        kind: 'ffmpeg',
        title: 'FFmpeg is missing',
        detail: `Test Live makes its streams with FFmpeg, and there is none at ${ffmpegPath}.`,
        hint: this.ffmpegHint(),
      });
      return;
    }
    this.ffmpegVersion = await readFfmpegVersion(ffmpegPath);
    try {
      this.engine = await Engine.create({ ffmpeg: ffmpegPath, font: process.env.FONT_PATH, log: this.log });
      this.problem = null;
    } catch (e) {
      this.setProblem({
        kind: 'ffmpeg',
        title: "FFmpeg doesn't work",
        detail: `FFmpeg (${ffmpegPath}) failed: ${ffmpegReason(e)}`,
        hint: this.ffmpegHint(),
      });
    }
  }

  private ffmpegHint(): string {
    if (process.env.FFMPEG_PATH) return 'FFMPEG_PATH is set: check it or unset it, then try again.';
    return this.opts.packaged
      ? 'Reinstall Test Live from its .dmg, then try again.'
      : 'Run `yarn fetch-binaries` in the repo, then try again.';
  }

  private setProblem(p: AppProblem): void {
    this.problem = p;
    this.log(`${p.title}: ${p.detail}`);
    this.changed();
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
      this.problem = null;
    } catch (e) {
      this.server = null;
      if (e instanceof NoFreePortError)
        this.setProblem({
          kind: 'ports',
          title: 'No free port',
          detail: `Ports ${e.from} to ${e.to} are all taken, so the streams can't be served.`,
          hint: 'Pick other ports in App settings, or quit the app that uses them.',
        });
      else
        this.setProblem({
          kind: 'server',
          title: 'The stream server could not start',
          detail: (e as Error).message,
          hint: 'Try again. If it keeps failing, quit and reopen Test Live.',
        });
    }
    this.changed();
  }

  /**
   * Tries again what failed: FFmpeg (the whole start-up), or the listeners and the HTTPS certificate (the server
   * restarts on the same ports; running channels go on, players reconnect).
   */
  retry(): Promise<Result> {
    this.retrying ??= (async (): Promise<Result> => {
      if (!this.engine) await this.init();
      else {
        await this.server?.close();
        this.server = null;
        await this.startServer();
        void this.refreshTrust();
      }
      return this.problem ? { ok: false, error: this.problem.title } : { ok: true };
    })().finally(() => (this.retrying = null));
    return this.retrying;
  }

  private changed(): void {
    this.updateKeepAwake();
    this.opts.onChange?.();
  }

  /** The channels and settings changed: main saves them. */
  private stateChanged(): void {
    this.opts.onStateChange?.(this.state());
  }

  /** What is stored between launches (never which channels run). */
  state(): StoredState {
    return { presets: this.entries.map((e) => structuredClone(e.preset)), settings: structuredClone(this.settings) };
  }

  // ---------- keep awake

  /** Channels running and players watching them, across all channels (the preview excluded). */
  activity(): Activity {
    const rts = this.engine?.channels() ?? [];
    const now = this.now();
    return { running: rts.length, players: rts.reduce((n, rt) => n + rt.players.count(now), 0) };
  }

  private updateKeepAwake(): void {
    if (!this.keepAwake) return;
    const was = this.keepAwake.awake;
    const now = this.keepAwake.update(this.settings.keepAwake, this.activity());
    if (now !== was) {
      this.log(now ? 'keeping the Mac awake' : 'the Mac may sleep again');
      this.opts.onChange?.();
    }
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
    if (!this.engine || !this.server)
      return { ok: false, error: this.problem?.title ?? 'The engine is not ready yet.' };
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
    this.stateChanged();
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
    this.stateChanged();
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
    this.stateChanged();
    if (portsChanged && this.engine) {
      // Rebind the listeners on the new ports; running channels go on (players need the new URLs).
      await this.server?.close();
      this.server = null;
      await this.startServer();
      if (!this.server) return { ok: false, error: this.problem?.detail ?? 'The stream server could not start.' };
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
      // Canceling the password prompt lands here too.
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
      renderError: renderError(rt, now),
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
        problem: this.problem,
        ports: s ? { http: s.ports.http, https: s.ports.https } : { http: this.settings.ports.http, https: null },
        hostname: s?.network.hostname ?? '',
        addresses: s?.network.addresses ?? [],
        httpsError: s ? s.httpsError : null,
        certError: s ? s.certError : null,
      },
      settings: structuredClone(this.settings),
      ca: { name: this.certs?.caName() ?? null, trustedOnMac: this.trusted, busy: this.trustBusy },
      keepingAwake: this.keepAwake?.awake ?? false,
      versions: { app: this.opts.appVersion, ffmpeg: this.ffmpegVersion },
    };
  }

  /** The names of the running channels (⌘Q confirms when there are any). */
  runningNames(): string[] {
    return this.entries.filter((e) => this.runtime(e.preset.id)).map((e) => e.preset.name);
  }

  /** Stops every channel and the server, and lets the Mac sleep again. */
  async close(): Promise<void> {
    if (this.awakeTimer) clearInterval(this.awakeTimer);
    this.awakeTimer = null;
    this.keepAwake?.release();
    await this.server?.close();
    this.server = null;
    this.engine?.close();
    this.engine = null;
  }
}

/** A failed segment render in the last RENDER_ERROR_MS, as the channel shows it. */
function renderError(rt: ChannelRuntime, now: number): string | null {
  const f = rt.stats.lastRenderFailure;
  if (!f || now - f.atMs > RENDER_ERROR_MS) return null;
  return `Segments fail to render, so players get errors. FFmpeg: ${shortReason(f.message)}`;
}

/** The useful end of an FFmpeg failure: its last stderr line, without the binary's path. */
function ffmpegReason(e: unknown): string {
  if (e instanceof FfmpegError && e.stderr.trim()) return lastLine(e.stderr);
  return shortReason((e as Error).message);
}

function shortReason(message: string): string {
  // "<path> exited with 1: a | b | c" → "c"; "cannot run <path>: spawn … ENOENT" stays as it is.
  const m = /exited with (\d+|null): (.*)$/s.exec(message);
  if (m) return m[2]!.split(' | ').at(-1)!.trim() || `exit code ${m[1]}`;
  return message;
}

function lastLine(text: string): string {
  return (
    text
      .trim()
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .at(-1) ?? ''
  );
}

function isExecutable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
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
