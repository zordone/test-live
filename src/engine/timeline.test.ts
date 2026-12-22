import { describe, expect, it } from 'vitest';
import { epochFor, Timeline } from './timeline.ts';

const D = 6;
/** A timeline with epoch 0, 6 s segments and a 10-segment window; `t(n)` = a moment inside segment n. */
function setup(windowSegments = 10) {
  const tl = new Timeline({ segmentDuration: D, windowSegments, epochMs: 0 });
  const t = (n: number, frac = 0.5) => (n + frac) * D * 1000;
  return { tl, t };
}

describe('epoch', () => {
  it('is UTC midnight of the day one hour before start-up', () => {
    expect(new Date(epochFor(Date.parse('2026-12-22T21:15:00Z'))).toISOString()).toBe('2026-12-22T00:00:00.000Z');
    expect(new Date(epochFor(Date.parse('2026-12-22T01:00:00Z'))).toISOString()).toBe('2026-12-22T00:00:00.000Z');
    // Right after midnight the epoch is the day before, so a 1 h DVR window has full history.
    expect(new Date(epochFor(Date.parse('2026-12-22T00:30:00Z'))).toISOString()).toBe('2026-12-21T00:00:00.000Z');
  });
});

describe('segment ↔ time math', () => {
  it('maps wall-clock time to segments', () => {
    const tl = new Timeline({ segmentDuration: 4, windowSegments: 15, epochMs: 1_000_000 });
    expect(tl.currentSeg(1_000_000)).toBe(0);
    expect(tl.currentSeg(1_003_999)).toBe(0);
    expect(tl.currentSeg(1_004_000)).toBe(1);
    expect(tl.segStartMs(10)).toBe(1_040_000);
    expect(tl.liveEdge(1_040_000)).toBe(9);
    expect(tl.windowStart(1_040_000)).toBe(-5);
  });

  it('lists the last complete segment as the live edge, and a window of W segments', () => {
    const { tl, t } = setup();
    expect(tl.liveEdge(t(100))).toBe(99);
    expect(tl.windowStart(t(100))).toBe(90);
    expect(tl.listedRuns(t(100))).toEqual([{ a: 90, b: 99 }]);
  });

  it('answers 200 inside the window, 404 for the future, 410 before the window', () => {
    const { tl, t } = setup();
    expect(tl.segmentStatus(99, t(100))).toBe(200);
    expect(tl.segmentStatus(90, t(100))).toBe(200);
    expect(tl.segmentStatus(100, t(100))).toBe(404); // still in production
    expect(tl.segmentStatus(105, t(100))).toBe(404);
    expect(tl.segmentStatus(89, t(100))).toBe(410);
  });

  it('rejects a program length that is not a multiple of the segment duration', () => {
    expect(() => new Timeline({ segmentDuration: 7, windowSegments: 10, epochMs: 0 })).toThrow();
  });
});

describe('programs', () => {
  it('are 15 min slots of the UTC day before any change (also in history)', () => {
    const { tl } = setup();
    expect(tl.programSegments).toBe(150);
    expect(tl.program(0)).toEqual({ number: 1, startSeg: 0, elapsed: 0, total: 900, nextChangeSeg: 150 });
    expect(tl.program(149)).toMatchObject({ number: 1, elapsed: 894 });
    expect(tl.program(150)).toMatchObject({ number: 2, startSeg: 150 });
    expect(tl.program(95 * 150)).toMatchObject({ number: 96 });
    expect(tl.program(96 * 150)).toMatchObject({ number: 1 }); // next day
    expect(tl.program(-1)).toMatchObject({ number: 96, startSeg: -150 }); // previous day
    expect(tl.programStartsAt(150)).toBe(true);
    expect(tl.programStartsAt(151)).toBe(false);
  });

  it('a program change starts program N+1 with a fresh 15 min, then auto-advance continues from it', () => {
    const { tl, t } = setup();
    const r = tl.apply('programChange', t(200));
    expect(r).toMatchObject({ ok: true, events: [{ type: 'programChange', seg: 201, program: 3 }] });
    expect(tl.program(200)).toMatchObject({ number: 2 });
    expect(tl.program(201)).toEqual({ number: 3, startSeg: 201, elapsed: 0, total: 900, nextChangeSeg: 351 });
    expect(tl.program(351)).toMatchObject({ number: 4, startSeg: 351 });
    expect(tl.programStartsAt(201)).toBe(true);
  });

  it('rejects a second program change for the same boundary', () => {
    const { tl, t } = setup();
    expect(tl.apply('programChange', t(200)).ok).toBe(true);
    expect(tl.apply('programChange', t(200, 0.9))).toEqual({
      ok: false,
      error: 'a program change is already scheduled for segment #201',
    });
    expect(tl.apply('programChange', t(201)).ok).toBe(true); // the next boundary is fine
  });
});

describe('events land at the first boundary not yet served', () => {
  it('next boundary = current + 1, or after the last committed segment', () => {
    const { tl, t } = setup();
    expect(tl.nextBoundary(t(100))).toBe(101);
    tl.commit(100); // the live edge pre-render
    expect(tl.nextBoundary(t(100))).toBe(101);
    tl.commit(103);
    expect(tl.nextBoundary(t(100))).toBe(104);
    expect(tl.apply('outageStart', t(100))).toMatchObject({ ok: true, events: [{ seg: 104 }] });
  });

  it('never schedules before an earlier event', () => {
    const { tl, t } = setup();
    expect(tl.apply('outageStart', t(100), 110)).toMatchObject({ ok: true, events: [{ seg: 110 }] });
    expect(tl.nextBoundary(t(100))).toBe(110);
    expect(tl.apply('outageEnd', t(100))).toMatchObject({ ok: true, events: [{ seg: 110 }] });
  });

  it('accepts a chosen future segment, never one that is too soon', () => {
    const { tl, t } = setup();
    expect(tl.apply('outageStart', t(100), 101)).toMatchObject({ ok: true, events: [{ seg: 101 }] });
    expect(tl.apply('outageEnd', t(100), 100)).toEqual({
      ok: false,
      error: 'segment #100 is too soon: the earliest possible is #101',
    });
    expect(tl.apply('outageEnd', t(100), 1.5).ok).toBe(false);
  });
});

describe('outages', () => {
  it('freeze the live edge, then leave a gap', () => {
    const { tl, t } = setup();
    tl.apply('outageStart', t(100)); // at 101
    expect(tl.status()).toBe('outage');
    expect(tl.effectiveStatus(t(100))).toBe('live'); // not reached yet
    expect(tl.isOutage(t(101))).toBe(true);
    expect(tl.liveEdge(t(105))).toBe(100); // stale playlist
    expect(tl.windowStart(t(105))).toBe(91);
    expect(tl.segmentStatus(101, t(105))).toBe(404);

    tl.apply('outageEnd', t(105)); // at 106
    expect(tl.missingRuns()).toEqual([{ from: 101, to: 106 }]);
    expect(tl.liveEdge(t(106))).toBe(100); // 106 is still in production
    expect(tl.liveEdge(t(107))).toBe(106);
    expect(tl.listedRuns(t(108))).toEqual([
      { a: 98, b: 100 },
      { a: 106, b: 107 },
    ]);
    expect(tl.exists(100)).toBe(true);
    expect(tl.exists(101)).toBe(false);
    expect(tl.exists(105)).toBe(false);
    expect(tl.exists(106)).toBe(true);
    expect(tl.segmentStatus(103, t(108))).toBe(404);
  });

  it('count missing segments and completed gaps before a segment (HLS media sequence, discontinuities)', () => {
    const { tl, t } = setup();
    tl.apply('outageStart', t(100));
    tl.apply('outageEnd', t(105)); // gap 101–105
    tl.apply('outageStart', t(110));
    tl.apply('outageEnd', t(111)); // gap 111
    expect(tl.missingBefore(101)).toBe(0);
    expect(tl.missingBefore(103)).toBe(2);
    expect(tl.missingBefore(106)).toBe(5);
    expect(tl.missingBefore(200)).toBe(6);
    expect(tl.gapsBefore(105)).toBe(0);
    expect(tl.gapsBefore(106)).toBe(1);
    expect(tl.gapsBefore(112)).toBe(2);
  });

  it('a zero-length outage (ended before it began) leaves no gap', () => {
    const { tl, t } = setup();
    tl.apply('outageStart', t(100));
    tl.apply('outageEnd', t(100, 0.9));
    expect(tl.events.map((e) => e.seg)).toEqual([101, 101]);
    expect(tl.missingRuns()).toEqual([]);
    expect(tl.gapsBefore(200)).toBe(0);
  });

  it('a program change is rejected during an outage', () => {
    const { tl, t } = setup();
    tl.apply('outageStart', t(100));
    expect(tl.apply('programChange', t(102))).toMatchObject({ ok: false });
  });

  it('a program auto-advancing inside an outage has no start segment on air', () => {
    const { tl, t } = setup();
    tl.apply('outageStart', t(148)); // 149
    tl.apply('outageEnd', t(152)); // 153
    expect(tl.program(150).startSeg).toBe(150);
    expect(tl.programStartsAt(150)).toBe(false);
    expect(tl.program(153)).toMatchObject({ number: 2, elapsed: 18 });
  });
});

describe('end and go live', () => {
  it('end freezes the edge and the window; go live resumes with a new program', () => {
    const { tl, t } = setup();
    tl.apply('end', t(100)); // at 101
    expect(tl.isEnded(t(101))).toBe(true);
    expect(tl.liveEdge(t(150))).toBe(100);
    expect(tl.windowStart(t(150))).toBe(91);
    expect(tl.segmentStatus(95, t(150))).toBe(200); // DVR stays seekable

    const live = tl.apply('goLive', t(150));
    expect(live).toMatchObject({
      ok: true,
      events: [
        { type: 'goLive', seg: 151 },
        { type: 'programChange', seg: 151, program: 3 },
      ],
    });
    expect(tl.status()).toBe('live');
    expect(tl.liveEdge(t(152))).toBe(151);
    expect(tl.missingRuns()).toEqual([{ from: 101, to: 151 }]);
    expect(tl.programStartsAt(151)).toBe(true);
  });

  it('POC bug: an outage cannot start while ended, so go live is never dark', () => {
    const { tl, t } = setup();
    tl.apply('end', t(100));
    expect(tl.apply('outageStart', t(110))).toMatchObject({
      ok: false,
      error: 'Outage start is not possible: the stream has ended',
    });
    tl.apply('goLive', t(120));
    expect(tl.exists(121)).toBe(true);
    expect(tl.liveEdge(t(125))).toBe(124);
  });

  it('End during an outage closes the outage first', () => {
    const { tl, t } = setup();
    tl.apply('outageStart', t(100));
    expect(tl.apply('end', t(103))).toMatchObject({
      ok: true,
      events: [
        { type: 'outageEnd', seg: 104 },
        { type: 'end', seg: 104 },
      ],
    });
    expect(tl.status()).toBe('ended');
    tl.apply('goLive', t(110));
    expect(tl.status()).toBe('live');
    expect(tl.exists(111)).toBe(true);
    expect(tl.missingRuns()).toEqual([{ from: 101, to: 111 }]); // outage and ended period merge into one gap
    expect(tl.gapsBefore(111)).toBe(1);
  });
});
