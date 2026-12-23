import { Flag, SkipForward, WifiOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { clockTime } from '../../shared/format.ts';
import type { ChannelView } from '../../shared/ipc.ts';
import type { LiveAction } from '../../shared/live-state.ts';

/**
 * Program change, Outage toggle, End stream → Go live again, and the last few events. Buttons are enabled per the
 * engine's state machine (`allowedActions`); a rejection's reason (the API's 409 text) shows under them.
 */
export function LiveControls({ channel }: { channel: ChannelView }) {
  const { live } = channel;
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!error) return;
    const t = window.setTimeout(() => setError(null), 6000);
    return () => window.clearTimeout(t);
  }, [error]);

  const allowed = (a: LiveAction) => live?.allowedActions.includes(a) ?? false;
  const act = (a: LiveAction) => {
    setError(null);
    void window.testLive.liveAction(channel.preset.id, a).then((r) => {
      if (!r.ok) setError(r.error);
    });
  };
  const inOutage = live?.status === 'outage';
  const ended = live?.status === 'ended';
  const wentLiveAgain = live?.status === 'live' && channel.log[0]?.text.startsWith('Went live again');

  let hint: string;
  if (!live) hint = 'Start the channel to use the live controls.';
  else if (ended) hint = 'After Go live again, players need to reload: the stream told them it was over.';
  else if (wentLiveAgain) hint = 'Players need to reload to follow the new live stream (the preview does it itself).';
  else hint = 'A change reaches players after their live delay (~20–30 s).';

  return (
    <section className="card" aria-labelledby="live-controls-title">
      <div className="card-head">
        <h2 id="live-controls-title" className="t-h4">
          Live controls
        </h2>
        <span className="hint">Takes effect at the next segment boundary</span>
      </div>

      {!ended && (
        <div className="controls">
          <button
            className="btn secondary btn-lg"
            disabled={!allowed('programChange')}
            onClick={() => act('programChange')}
          >
            <SkipForward size={16} aria-hidden />
            Program change
          </button>
          <button
            className={`btn btn-lg ${inOutage ? 'warn' : 'secondary'}`}
            disabled={!allowed(inOutage ? 'outageEnd' : 'outageStart')}
            aria-pressed={inOutage}
            onClick={() => act(inOutage ? 'outageEnd' : 'outageStart')}
          >
            <WifiOff size={16} aria-hidden />
            {inOutage ? 'End outage' : 'Start outage'}
          </button>
          <button className="btn danger btn-lg push-right" disabled={!allowed('end')} onClick={() => act('end')}>
            <Flag size={16} aria-hidden />
            End stream
          </button>
        </div>
      )}
      {ended && (
        <div className="ended-row tl-in">
          <span>Players now see a finished stream.</span>
          <button className="btn primary btn-lg btn-strong" disabled={!allowed('goLive')} onClick={() => act('goLive')}>
            Go live again
          </button>
        </div>
      )}
      <p className={error ? 'controls-hint controls-error' : 'controls-hint'} role={error ? 'alert' : undefined}>
        {error ?? hint}
      </p>

      <div className="event-log" aria-label="Event log">
        {channel.log.length === 0 && <span className="log-empty">No events yet</span>}
        {channel.log.map((ev) => (
          <div key={`${ev.at}|${ev.text}`} className="log-line tl-in">
            <span className="mono log-time">{clockTime(ev.at)}</span>
            <span>{ev.text}</span>
          </div>
        ))}
      </div>
    </section>
  );
}
