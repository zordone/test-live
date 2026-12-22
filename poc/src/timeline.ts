// Deterministic channel timeline: everything about segment N is a pure function of (config, event log, N).
import { channel, epochMs, windowSegments } from './config.ts';

export type EventType = 'programChange' | 'outageStart' | 'outageEnd' | 'end' | 'goLive';
export interface TimelineEvent { type: EventType; seg: number; at: string; program?: number }

export interface ProgramInfo { number: number; startSeg: number; elapsed: number; total: number; nextChangeSeg: number }

const segMs = () => channel.segDur * 1000;

export class Timeline {
  events: TimelineEvent[] = [];
  /** Highest segment index whose content has been rendered or served (any rendition/track). */
  maxCommitted = -1;
  readonly startSeg: number;

  constructor(now = Date.now()) {
    this.startSeg = this.currentSeg(now);
    // No start-up event: until the first manual change, programs are fixed 15 min slots aligned to the epoch
    // (UTC midnight), so the DVR history before start-up looks exactly like the time after it.
  }

  /** Segment currently being "produced" (not yet complete). */
  currentSeg(now = Date.now()) { return Math.floor((now - epochMs) / segMs()); }
  segStartMs(n: number) { return epochMs + n * segMs(); }

  commit(n: number) { if (n > this.maxCommitted) this.maxCommitted = n; }

  /** Events apply at the first segment boundary that is in the future AND not yet rendered/served. */
  nextBoundary(now = Date.now()) { return Math.max(this.maxCommitted + 1, this.currentSeg(now) + 1); }

  private intervals(type: 'outage' | 'ended') {
    const [open, close] = type === 'outage' ? ['outageStart', 'outageEnd'] : ['end', 'goLive'];
    const out: { from: number; to: number }[] = [];
    let cur: number | null = null;
    for (const e of this.events) {
      if (e.type === open && cur === null) cur = e.seg;
      else if (e.type === close && cur !== null) { out.push({ from: cur, to: e.seg }); cur = null; }
    }
    if (cur !== null) out.push({ from: cur, to: Infinity });
    return out;
  }
  outages() { return this.intervals('outage'); }
  endings() { return this.intervals('ended'); }

  /** Does segment n exist at all (not inside an outage or an ended period)? */
  exists(n: number) {
    return ![...this.outages(), ...this.endings()].some((i) => n >= i.from && n < i.to);
  }

  /** Merged runs of missing segments (outages and ended periods), sorted. */
  missingRuns() {
    const all = [...this.outages(), ...this.endings()].sort((x, y) => x.from - y.from);
    const out: { from: number; to: number }[] = [];
    for (const i of all) {
      const last = out.at(-1);
      if (last && i.from <= last.to) last.to = Math.max(last.to, i.to); else out.push({ ...i });
    }
    return out;
  }
  /** How many segment indices < n do not exist (deterministic: only past gaps count). */
  missingBefore(n: number) { return this.missingRuns().reduce((acc, r) => acc + Math.max(0, Math.min(r.to, n) - r.from), 0); }
  /** How many complete gaps end at or before n (= HLS discontinuities before segment n). */
  gapsBefore(n: number) { return this.missingRuns().filter((r) => r.to <= n).length; }

  isOutage(now = Date.now()) { const o = this.outages().at(-1); return !!o && o.to === Infinity && this.currentSeg(now) >= o.from; }
  isEnded(now = Date.now()) { const e = this.endings().at(-1); return !!e && e.to === Infinity && this.currentSeg(now) >= e.from; }

  /**
   * Last segment a manifest may list. Normally the last complete segment; frozen during an outage
   * (stale playlist) and after an end.
   */
  liveEdge(now = Date.now()) {
    let edge = this.currentSeg(now) - 1;
    for (const i of [...this.outages(), ...this.endings()]) if (edge >= i.from && edge < i.to) edge = i.from - 1;
    return edge;
  }

  /** First segment still inside the time-shift window (segments before it return 410). */
  windowStart(now = Date.now()) { return this.liveEdge(now) - windowSegments() + 1; }

  /**
   * Programs are always `programNominal` (15 min) long and auto-advance. Before any manual change they are slots
   * aligned to the epoch, numbered by their slot of the UTC day (1–96; negative segments = the previous day).
   * A manual change starts a new program at that boundary (number + 1) and auto-advance continues from there.
   */
  program(n: number): ProgramInfo {
    const nominalSegs = channel.programNominal / channel.segDur;
    let base: TimelineEvent | null = null;
    for (const e of this.events) if (e.type === 'programChange' && e.seg <= n) base = e;
    const from = base ? base.seg : 0;
    const k = Math.floor((n - from) / nominalSegs);
    const startSeg = from + k * nominalSegs;
    const perDay = Math.round(86400 / channel.programNominal);
    const number = base ? base.program! + k : (((k % perDay) + perDay) % perDay) + 1;
    return { number, startSeg, elapsed: (n - startSeg) * channel.segDur, total: channel.programNominal, nextChangeSeg: startSeg + nominalSegs };
  }

  add(type: EventType, now = Date.now()): TimelineEvent | { error: string } {
    const seg = this.nextBoundary(now);
    const at = new Date(now).toISOString();
    if (type === 'programChange') {
      if (this.isEnded(now)) return { error: 'stream has ended' };
      const ev = { type, seg, at, program: this.program(seg).number + 1 };
      this.events.push(ev); return ev;
    }
    if (type === 'outageStart' || type === 'outageEnd') {
      const open = this.outages().at(-1)?.to === Infinity;
      const ev = { type: (open ? 'outageEnd' : 'outageStart') as EventType, seg, at };
      this.events.push(ev); return ev;
    }
    if (type === 'end') {
      if (this.endings().at(-1)?.to === Infinity) return { error: 'already ended' };
      const ev = { type, seg, at }; this.events.push(ev); return ev;
    }
    if (type === 'goLive') {
      if (this.endings().at(-1)?.to !== Infinity) return { error: 'not ended' };
      const ev = { type, seg, at }; this.events.push(ev);
      // A new event goes live with a new program.
      this.events.push({ type: 'programChange', seg, at, program: this.program(seg).number + 1 });
      return ev;
    }
    return { error: 'unknown event' };
  }

  state(now = Date.now()) {
    const edge = this.liveEdge(now);
    return {
      now: new Date(now).toISOString(), epoch: new Date(epochMs).toISOString(),
      currentSeg: this.currentSeg(now), liveEdge: edge, windowStart: this.windowStart(now), maxCommitted: this.maxCommitted,
      outage: this.isOutage(now), ended: this.isEnded(now), program: this.program(Math.max(edge, 0)), events: this.events,
    };
  }
}
