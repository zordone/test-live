// The contract between the main process and the UI (renderer): what the UI sees (AppSnapshot, pushed by main every
// second and after every change) and what it can ask for (TestLiveApi, exposed by the preload script as
// `window.testLive`). Plain types: no Node, DOM or Electron APIs.
import type { ChannelPreset } from './channel-preset.ts';
import type { EventType, LiveAction, LiveStatus } from './live-state.ts';

/** Keep Mac awake (PLAN §2, App settings). The PowerManager that acts on it comes in M4. */
export type KeepAwakeMode = 'off' | 'live' | 'players';

export interface AppSettings {
  keepAwake: KeepAwakeMode;
  /**
   * Offer the stream URLs over HTTPS (this Mac and the network), for pages served over HTTPS, which can't load plain
   * HTTP streams. Off by default: plain HTTP works everywhere with no certificate.
   */
  https: boolean;
  /** Preferred ports; the server uses the next free one when a port is taken. */
  ports: { http: number; https: number };
}

/** One line of a channel's event log, as the UI shows it. */
export interface LogEntry {
  /** When it happened (ms since 1970): the click, for live controls. */
  at: number;
  text: string;
}

/** A running channel's live state. */
export interface LiveView {
  /** After every scheduled event: what the live controls act on (and what the badge shows). */
  status: LiveStatus;
  /** What is on air right now (an event lands at the next segment boundary). */
  onAir: LiveStatus;
  allowedActions: LiveAction[];
  startedAt: number;
  /**
   * When the stream last (re)started on air: the start, or the boundary where the last Go live took effect. The preview
   * reloads when it changes (players must reload after Go live: the ended playlist told them no more was coming).
   */
  liveSince: number;
  /** Start of the open outage on air (ms), or null. */
  outageSince: number | null;
  players: number;
}

export type RunState = 'off' | 'starting' | 'on';

export interface ChannelView {
  /** The saved settings (what the next start uses). */
  preset: ChannelPreset;
  /** The settings the running channel started with; differs from `preset` after a Save until "Restart to apply". */
  runningPreset: ChannelPreset | null;
  run: RunState;
  live: LiveView | null;
  /** Newest first. */
  log: LogEntry[];
  /** Why the last start failed, if it did. */
  error: string | null;
}

export interface ServerView {
  /** The engine and the listeners are up. */
  ready: boolean;
  /** Why they aren't, if they failed. */
  error: string | null;
  /** The ports in use (https: null when HTTPS isn't running). */
  ports: { http: number; https: number | null };
  /** `<LocalHostName>.local` */
  hostname: string;
  /** The Mac's reachable IPv4 addresses, the primary one first. */
  addresses: string[];
  httpsError: string | null;
}

export interface CaView {
  /** As devices show it, e.g. "mkcert zord@Zords-MacBook-Pro.local"; null before the CA exists. */
  name: string | null;
  /** Whether this Mac trusts the CA (login keychain); null while unknown. */
  trustedOnMac: boolean | null;
  /** A trust change is running (macOS asks for the password). */
  busy: boolean;
}

export interface AppSnapshot {
  /** Main's clock (ms), so timers in the UI agree with the engine. */
  now: number;
  channels: ChannelView[];
  server: ServerView;
  settings: AppSettings;
  ca: CaView;
  versions: { app: string; ffmpeg: string | null };
}

export type Result = { ok: true } | { ok: false; error: string };

/** Save only, save and start (a stopped channel), or save and restart (a running one: "Restart to apply"). */
export type SaveMode = 'save' | 'start' | 'restart';

export interface TestLiveApi {
  getSnapshot(): Promise<AppSnapshot>;
  /** Returns the unsubscribe function. */
  onSnapshot(listener: (s: AppSnapshot) => void): () => void;
  startChannel(id: string): Promise<Result>;
  stopChannel(id: string): Promise<Result>;
  liveAction(id: string, action: LiveAction): Promise<Result>;
  /** Adds the channel if its id is new, else updates it. */
  saveChannel(preset: ChannelPreset, mode: SaveMode): Promise<Result>;
  deleteChannel(id: string): Promise<Result>;
  setSettings(patch: Partial<AppSettings>): Promise<Result>;
  trustCa(): Promise<Result>;
  untrustCa(): Promise<Result>;
  copyText(text: string): Promise<void>;
}

/** IPC channel names. */
export const IPC = {
  getSnapshot: 'app:get-snapshot',
  snapshot: 'app:snapshot',
  startChannel: 'channel:start',
  stopChannel: 'channel:stop',
  liveAction: 'channel:live-action',
  saveChannel: 'channel:save',
  deleteChannel: 'channel:delete',
  setSettings: 'settings:set',
  trustCa: 'ca:trust',
  untrustCa: 'ca:untrust',
  copyText: 'clipboard:write',
} as const;

/** A timeline event as the engine logs it (the fields the event log needs). */
export interface TimelineEventLike {
  type: EventType;
  seg: number;
  /** When it was requested (ISO). */
  at: string;
  program?: number;
}
