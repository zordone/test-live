import { describe, expect, it } from 'vitest';
import {
  allowedActions,
  LIVE_ACTIONS,
  statusAfter,
  transition,
  type LiveAction,
  type LiveStatus,
} from './live-state.ts';

describe('live-control state machine', () => {
  const valid: [LiveStatus, LiveAction, LiveStatus, string[]][] = [
    ['live', 'programChange', 'live', ['programChange']],
    ['live', 'outageStart', 'outage', ['outageStart']],
    ['live', 'end', 'ended', ['end']],
    ['outage', 'outageEnd', 'live', ['outageEnd']],
    ['outage', 'end', 'ended', ['outageEnd', 'end']], // End closes an open outage
    ['ended', 'goLive', 'live', ['goLive', 'programChange']], // a new program starts
  ];

  it.each(valid)('%s + %s → %s', (from, action, next, events) => {
    expect(transition(from, action)).toEqual({ ok: true, next, events });
  });

  const invalid = (['live', 'outage', 'ended'] as LiveStatus[]).flatMap((s) =>
    LIVE_ACTIONS.filter((a) => !valid.some(([f, va]) => f === s && va === a)).map((a) => [s, a] as const),
  );

  it('rejects every other transition (9 of them)', () => {
    expect(invalid).toHaveLength(9);
    for (const [s, a] of invalid) {
      const t = transition(s, a);
      expect(t.ok, `${s} + ${a}`).toBe(false);
      if (!t.ok) expect(t.error).toMatch(/is not possible/);
    }
  });

  it('POC bug 1: an outage cannot start while ended', () => {
    expect(transition('ended', 'outageStart')).toMatchObject({
      ok: false,
      error: 'Outage start is not possible: the stream has ended',
    });
  });

  it('POC bug 2: Go live never starts inside an open outage (End closes it first)', () => {
    const end = transition('outage', 'end');
    expect(end).toEqual({ ok: true, next: 'ended', events: ['outageEnd', 'end'] });
    expect(statusAfter([{ type: 'outageStart' }, { type: 'outageEnd' }, { type: 'end' }, { type: 'goLive' }])).toBe(
      'live',
    );
    expect(transition('outage', 'goLive').ok).toBe(false);
  });

  it('lists the allowed actions per status (for the UI buttons)', () => {
    expect(allowedActions('live')).toEqual(['programChange', 'outageStart', 'end']);
    expect(allowedActions('outage')).toEqual(['outageEnd', 'end']);
    expect(allowedActions('ended')).toEqual(['goLive']);
  });

  it('replays an event log', () => {
    expect(statusAfter([])).toBe('live');
    expect(statusAfter([{ type: 'programChange' }, { type: 'outageStart' }])).toBe('outage');
    expect(statusAfter([{ type: 'end' }])).toBe('ended');
  });
});
