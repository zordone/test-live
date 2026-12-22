// Deterministic channel timeline: everything about segment N is a pure function of (config, event log, N).
import { channel, epochMs, windowSegments } from './config.ts';

export type EventType = 'programChange' | 'outageStart' | 'outageEnd' | 'end' | 'goLive';
export interface TimelineEvent { type: EventType; seg: number; at: string; program?: number; autoFrom?: number }

export interface ProgramInfo { number: number; startSeg: number; elapsed: number; total: number; nextChangeSeg: number }

const segMs = () => channel.segDur * 1000;

export class Timeline {
  events: TimelineEvent[] = [];
  /** Highest segment index whose content has been rendered or served (any rendition/track). */
  maxCommitted = -1;
  readonly startSeg: number;

  constructor(now = Date.now()) {
    this.startSeg = this.currentSeg(now);
    // Before-start content: one long program that already covers the whole DVR window.
    // Its nominal clock starts at app start, so it runs until one nominal length after start.
    this.events.push({ type: 'programChange', seg: this.startSeg - windowSegments(), at: new Date(now).toISOString(), program: 1, autoFrom: this.startSeg });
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

  program(n: number): ProgramInfo {
    const nominalSegs = channel.programNominal / channel.segDur;
    let base = this.events[0];
    for (const e of this.events) if (e.type === 'programChange' && e.seg <= n) base = e;
    const from = base.autoFrom ?? base.seg;
    const k = Math.max(0, Math.floor((n - from) / nominalSegs)); // auto-advance at nominal end
    const startSeg = k === 0 ? base.seg : from + k * nominalSegs;
    const nextChangeSeg = from + (k + 1) * nominalSegs;
    // The before-start program is longer than nominal: its total is its real planned length.
    return { number: base.program! + k, startSeg, elapsed: (n - startSeg) * channel.segDur, total: (nextChangeSeg - startSeg) * channel.segDur, nextChangeSeg };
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
