// The live-control state machine (docs/engine.md, "Control API"). The engine rejects invalid transitions with it,
// and the UI uses `allowedActions` to enable only the buttons that apply.
//
//   Live ⇄ Outage          outageStart / outageEnd
//   Live → Live            programChange (only while live)
//   Live, Outage → Ended   end (End closes an open outage first)
//   Ended → Live           goLive (a new program starts)
//
// POC bugs this prevents: an outage could start while ended, and Go live then started inside that open outage, so the
// stream stayed dark.

export type LiveStatus = 'live' | 'outage' | 'ended';
export type LiveAction = 'programChange' | 'outageStart' | 'outageEnd' | 'end' | 'goLive';
/** What gets written to the channel's event log. */
export type EventType = 'programChange' | 'outageStart' | 'outageEnd' | 'end' | 'goLive';

export const LIVE_ACTIONS: readonly LiveAction[] = ['programChange', 'outageStart', 'outageEnd', 'end', 'goLive'];

export type Transition = { ok: true; next: LiveStatus; events: EventType[] } | { ok: false; error: string };

const TABLE: Record<LiveStatus, Partial<Record<LiveAction, { next: LiveStatus; events: EventType[] }>>> = {
  live: {
    programChange: { next: 'live', events: ['programChange'] },
    outageStart: { next: 'outage', events: ['outageStart'] },
    end: { next: 'ended', events: ['end'] },
  },
  outage: {
    outageEnd: { next: 'live', events: ['outageEnd'] },
    end: { next: 'ended', events: ['outageEnd', 'end'] },
  },
  ended: {
    // Going live again starts a new program.
    goLive: { next: 'live', events: ['goLive', 'programChange'] },
  },
};

const REASONS: Record<LiveStatus, string> = {
  live: 'the stream is live',
  outage: 'the stream is in an outage',
  ended: 'the stream has ended',
};

export function transition(status: LiveStatus, action: LiveAction): Transition {
  const t = TABLE[status][action];
  if (t) return { ok: true, next: t.next, events: [...t.events] };
  return { ok: false, error: `${ACTION_LABELS[action]} is not possible: ${REASONS[status]}` };
}

export function allowedActions(status: LiveStatus): LiveAction[] {
  return LIVE_ACTIONS.filter((a) => TABLE[status][a]);
}

export const ACTION_LABELS: Record<LiveAction, string> = {
  programChange: 'Program change',
  outageStart: 'Outage start',
  outageEnd: 'Outage end',
  end: 'End stream',
  goLive: 'Go live again',
};

/** The status after replaying a whole event log from a live start. */
export function statusAfter(events: readonly { type: EventType }[]): LiveStatus {
  let s: LiveStatus = 'live';
  for (const e of events) {
    if (e.type === 'outageStart') s = 'outage';
    else if (e.type === 'outageEnd' || e.type === 'goLive') s = 'live';
    else if (e.type === 'end') s = 'ended';
  }
  return s;
}
