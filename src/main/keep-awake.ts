// Keep Mac awake (docs/app.md, "Lifecycle"): decides when the Mac may not sleep. Electron-free and tested with an
// injected clock; main turns the decision into a powerSaveBlocker ('prevent-app-suspension').
//
//   off      never holds the Mac awake
//   live     while any channel runs (live, in an outage or ended: it still serves its stream)
//   players  while channels run and players are watching; after IDLE_SLEEP_MS with no players (counted from the last
//            player, or from the start when nobody came) the Mac may sleep again. The app's own preview isn't a player.
import type { KeepAwakeMode } from '../shared/ipc.ts';

/** "lets the Mac sleep after 30 min with no players connected" */
export const IDLE_SLEEP_MS = 30 * 60 * 1000;

export interface Activity {
  /** Channels running (any status). */
  running: number;
  /** Players connected across all channels (the preview excluded). */
  players: number;
}

export interface Blocker {
  start(): void;
  stop(): void;
}

export interface KeepAwakeOptions {
  blocker: Blocker;
  /** How long "players" mode stays awake without players. */
  idleMs?: number;
  now?: () => number;
}

export class KeepAwake {
  private readonly blocker: Blocker;
  private readonly idleMs: number;
  private readonly now: () => number;
  /** When the Mac last had a reason to stay awake in "players" mode: a player seen, or channels starting to run. */
  private lastActive: number | null = null;
  private wasRunning = false;
  private holding = false;

  constructor(opts: KeepAwakeOptions) {
    this.blocker = opts.blocker;
    this.idleMs = opts.idleMs ?? IDLE_SLEEP_MS;
    this.now = opts.now ?? Date.now;
  }

  /** Whether the Mac is held awake right now. */
  get awake(): boolean {
    return this.holding;
  }

  /** Call on every change and regularly (main does it once a second). Returns whether the Mac is held awake. */
  update(mode: KeepAwakeMode, activity: Activity): boolean {
    const now = this.now();
    const running = activity.running > 0;
    // The idle clock starts when channels start running and restarts with every player seen.
    if (running && (!this.wasRunning || activity.players > 0)) this.lastActive = now;
    if (!running) this.lastActive = null;
    this.wasRunning = running;

    let want: boolean;
    if (mode === 'off' || !running) want = false;
    else if (mode === 'live') want = true;
    else want = activity.players > 0 || (this.lastActive !== null && now - this.lastActive < this.idleMs);

    if (want !== this.holding) {
      this.holding = want;
      if (want) this.blocker.start();
      else this.blocker.stop();
    }
    return want;
  }

  /** Lets the Mac sleep again (quitting). */
  release(): void {
    if (!this.holding) return;
    this.holding = false;
    this.blocker.stop();
  }
}
