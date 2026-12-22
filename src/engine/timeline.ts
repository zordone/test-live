// Deterministic channel timeline: everything about segment N is a pure function of (preset, event log, N).
// Media time is "seconds since the epoch"; segment N covers [N·d, (N+1)·d).
import { PROGRAM_SECONDS } from './constants.ts';
import { statusAfter, transition, type EventType, type LiveAction, type LiveStatus } from '../shared/live-state.ts';

export interface TimelineEvent {
  type: EventType;
  /** The segment the event takes effect at (its start boundary). */
  seg: number;
  /** When it was requested (ISO). */
  at: string;
  /** programChange only: the new program's number. */
  program?: number;
}

export interface ProgramInfo {
  number: number;
  startSeg: number;
  /** Seconds since the program started, at the start of the segment asked about. */
  elapsed: number;
  total: number;
  nextChangeSeg: number;
}

export interface Run {
  from: number;
  /** Exclusive; Infinity while open. */
  to: number;
}

export type ApplyResult = { ok: true; events: TimelineEvent[] } | { ok: false; error: string };

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/**
 * The timeline origin for a channel started at `startedAtMs`: UTC midnight of the day one hour earlier. Programs are
 * slots of the UTC day, and the media time at start-up is always ≥ 1 h, so even the longest DVR window (1 h) has
 * full history right after midnight (no negative segment numbers).
 */
export function epochFor(startedAtMs: number): number {
  return Math.floor((startedAtMs - HOUR_MS) / DAY_MS) * DAY_MS;
}

export class Timeline {
  readonly segmentDuration: number;
  readonly windowSegments: number;
  readonly epochMs: number;
  readonly programSegments: number;
  private readonly log: TimelineEvent[] = [];
  private runs: Run[] = [];
  /** Highest segment whose content has been rendered or served (any track). Events never land at or before it. */
  maxCommitted = -1;

  constructor(opts: { segmentDuration: number; windowSegments: number; epochMs: number }) {
    this.segmentDuration = opts.segmentDuration;
    this.windowSegments = opts.windowSegments;
    this.epochMs = opts.epochMs;
    if (PROGRAM_SECONDS % opts.segmentDuration !== 0)
      throw new Error('program length must be a multiple of the segment duration');
    this.programSegments = PROGRAM_SECONDS / opts.segmentDuration;
  }

  get events(): readonly TimelineEvent[] {
    return this.log;
  }

  /** Segment currently being "produced" (started, not yet complete). */
  currentSeg(now: number): number {
    return Math.floor((now - this.epochMs) / (this.segmentDuration * 1000));
  }

  segStartMs(n: number): number {
    return this.epochMs + n * this.segmentDuration * 1000;
  }

  commit(n: number): void {
    if (n > this.maxCommitted) this.maxCommitted = n;
  }

  /** Where a new event lands: the first boundary that is in the future, not yet served, and not before earlier events. */
  nextBoundary(now: number): number {
    return Math.max(this.maxCommitted + 1, this.currentSeg(now) + 1, this.log.at(-1)?.seg ?? -Infinity);
  }

  /** The logical status after every logged event, including ones scheduled for a future boundary. */
  status(): LiveStatus {
    return statusAfter(this.log);
  }

  /** The status actually on air at `now` (scheduled events not yet reached don't count). */
  effectiveStatus(now: number): LiveStatus {
    const cur = this.currentSeg(now);
    return statusAfter(this.log.filter((e) => e.seg <= cur));
  }

  /**
   * Requests a live control. It is checked against the state machine and takes effect at `nextBoundary`, or at `at` if
   * given (a chosen future segment, e.g. to fire an outage at a specific alignment; never earlier than nextBoundary).
   */
  apply(action: LiveAction, now: number, at?: number): ApplyResult {
    const t = transition(this.status(), action);
    if (!t.ok) return t;
    const earliest = this.nextBoundary(now);
    if (at !== undefined && (!Number.isInteger(at) || at < earliest)) {
      return { ok: false, error: `segment #${at} is too soon: the earliest possible is #${earliest}` };
    }
    const seg = at ?? earliest;
    const last = this.log.at(-1);
    if (action === 'programChange' && last?.type === 'programChange' && last.seg === seg) {
      return { ok: false, error: `a program change is already scheduled for segment #${seg}` };
    }
    const iso = new Date(now).toISOString();
    const added: TimelineEvent[] = [];
    for (const type of t.events) {
      const e: TimelineEvent =
        type === 'programChange'
          ? { type, seg, at: iso, program: this.program(seg).number + 1 }
          : { type, seg, at: iso };
      this.log.push(e);
      added.push(e);
    }
    this.runs = this.computeMissingRuns();
    return { ok: true, events: added };
  }

  private intervals(open: EventType, close: EventType): Run[] {
    const out: Run[] = [];
    let from: number | null = null;
    for (const e of this.log) {
      if (e.type === open && from === null) from = e.seg;
      else if (e.type === close && from !== null) {
        out.push({ from, to: e.seg });
        from = null;
      }
    }
    if (from !== null) out.push({ from, to: Infinity });
    return out;
  }

  private computeMissingRuns(): Run[] {
    const all = [...this.intervals('outageStart', 'outageEnd'), ...this.intervals('end', 'goLive')]
      .filter((r) => r.to > r.from) // an outage ended before it began is no gap
      .sort((x, y) => x.from - y.from);
    const out: Run[] = [];
    for (const r of all) {
      const last = out.at(-1);
      if (last && r.from <= last.to) last.to = Math.max(last.to, r.to);
      else out.push({ ...r });
    }
    return out;
  }

  /** Sorted, merged runs of segments that don't exist (outages, ended periods). */
  missingRuns(): readonly Run[] {
    return this.runs;
  }

  /** Does segment n exist (not inside an outage or an ended period)? Says nothing about time. */
  exists(n: number): boolean {
    return !this.runs.some((r) => n >= r.from && n < r.to);
  }

  /** How many segment indices below n don't exist. Only past gaps count, so the value never changes once n is listed. */
  missingBefore(n: number): number {
    return this.runs.reduce((acc, r) => acc + Math.max(0, Math.min(r.to, n) - r.from), 0);
  }

  /** How many complete gaps end at or before n (= HLS discontinuities before segment n). */
  gapsBefore(n: number): number {
    return this.runs.filter((r) => r.to <= n).length;
  }

  /** Last segment a manifest may list: the last complete one; frozen during an outage and after an end. */
  liveEdge(now: number): number {
    let edge = this.currentSeg(now) - 1;
    for (let i = this.runs.length - 1; i >= 0; i--) {
      const r = this.runs[i]!;
      if (edge >= r.from && edge < r.to) edge = r.from - 1;
    }
    return edge;
  }

  /** First segment still inside the time-shift window (older ones return 410). */
  windowStart(now: number): number {
    return this.liveEdge(now) - this.windowSegments + 1;
  }

  isOutage(now: number): boolean {
    return this.effectiveStatus(now) === 'outage';
  }

  isEnded(now: number): boolean {
    return this.effectiveStatus(now) === 'ended';
  }

  /** HTTP status for a segment request: 200, 404 (future, or never existed) or 410 (fell out of the window). */
  segmentStatus(n: number, now: number): 200 | 404 | 410 {
    if (n > this.liveEdge(now) || !this.exists(n)) return 404;
    if (n < this.windowStart(now)) return 410;
    return 200;
  }

  /** Existing segments in the window, as contiguous runs [a, b] (inclusive). */
  listedRuns(now: number): { a: number; b: number }[] {
    const edge = this.liveEdge(now);
    const out: { a: number; b: number }[] = [];
    let a: number | null = null;
    for (let n = Math.max(this.windowStart(now), 0); n <= edge + 1; n++) {
      const ok = n <= edge && this.exists(n);
      if (ok && a === null) a = n;
      if (!ok && a !== null) {
        out.push({ a, b: n - 1 });
        a = null;
      }
    }
    return out;
  }

  /**
   * Programs are always 15 min and auto-advance. Before the first manual change they are slots of the UTC day aligned
   * to the epoch (UTC midnight), numbered 1–96, so DVR history before start-up looks like the time after it. A
   * program change starts program (number + 1) at its boundary, and auto-advance continues from there.
   */
  program(n: number): ProgramInfo {
    let base: TimelineEvent | null = null;
    for (const e of this.log) if (e.type === 'programChange' && e.seg <= n) base = e;
    const from = base ? base.seg : 0;
    const k = Math.floor((n - from) / this.programSegments);
    const startSeg = from + k * this.programSegments;
    const perDay = Math.round(86_400 / PROGRAM_SECONDS);
    const number = base ? base.program! + k : (((k % perDay) + perDay) % perDay) + 1;
    return {
      number,
      startSeg,
      elapsed: (n - startSeg) * this.segmentDuration,
      total: PROGRAM_SECONDS,
      nextChangeSeg: startSeg + this.programSegments,
    };
  }

  /** Does a program start exactly at segment n (and is n on air)? Program markers and the beep use this. */
  programStartsAt(n: number): boolean {
    return this.exists(n) && this.program(n).startSeg === n;
  }
}
