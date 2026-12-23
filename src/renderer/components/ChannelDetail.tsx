import { useState } from 'react';
import { hms, playersLabel, type AddressMode } from '../../shared/format.ts';
import type { AppSnapshot, ChannelView } from '../../shared/ipc.ts';
import { ChannelCard } from './ChannelCard.tsx';
import { LiveControls } from './LiveControls.tsx';
import { Preview } from './Preview.tsx';
import { ProblemBanner } from './ProblemBanner.tsx';
import { StreamUrls } from './StreamUrls.tsx';

interface ChannelDetailProps {
  channel: ChannelView;
  snapshot: AppSnapshot;
  urlMode: AddressMode;
  onUrlMode: (m: AddressMode) => void;
  onAppSettings: () => void;
  onHttpsSettings: () => void;
  onSettings: () => void;
  onShowQr: () => void;
}

function badge(ch: ChannelView): { text: string; cls: string } {
  if (ch.run === 'starting') return { text: 'Starting', cls: 'badge' };
  if (!ch.live) return { text: 'Off air', cls: 'badge' };
  if (ch.live.status === 'outage') return { text: 'Outage', cls: 'badge badge-outage' };
  if (ch.live.status === 'ended') return { text: 'Ended', cls: 'badge' };
  return { text: 'Live', cls: 'badge badge-live' };
}

export function ChannelDetail({
  channel,
  snapshot,
  urlMode,
  onUrlMode,
  onAppSettings,
  onHttpsSettings,
  onSettings,
  onShowQr,
}: ChannelDetailProps) {
  const [error, setError] = useState<string | null>(null);
  const { live } = channel;
  const id = channel.preset.id;
  const b = badge(channel);
  const canStart = snapshot.server.ready && channel.run === 'off';

  const start = () => {
    setError(null);
    void window.testLive.startChannel(id).then((r) => !r.ok && setError(r.error));
  };
  const stop = () => {
    setError(null);
    void window.testLive.stopChannel(id);
  };

  let subline: string;
  if (live) subline = `Up ${hms(snapshot.now - live.startedAt)} · ${playersLabel(live.players)}`;
  else if (channel.run === 'starting') subline = 'Starting…';
  else subline = 'Stopped · URLs return 404 until you start it';

  // A failed start (this click or the last one), else segments that fail to render while it runs.
  const shownError = error ?? channel.error ?? live?.renderError ?? null;
  const { problem } = snapshot.server;
  return (
    <main className="detail" aria-label={channel.preset.name}>
      <header className="detail-head">
        <div className="title-block">
          <div className="title-row">
            <h1 className="t-h2">{channel.preset.name}</h1>
            {/* Keyed by the text, so every status change fades in. */}
            <span key={b.text} className={`${b.cls} tl-in`} data-testid="status-badge">
              {b.text}
            </span>
          </div>
          <span className="subline">{subline}</span>
        </div>
        <button className="btn secondary btn-lg" onClick={onSettings}>
          Settings
        </button>
        {channel.run === 'off' ? (
          <button className="btn primary btn-lg btn-strong" onClick={start} disabled={!canStart}>
            Start
          </button>
        ) : (
          <button className="btn danger btn-lg btn-strong" onClick={stop} disabled={channel.run === 'starting'}>
            Stop
          </button>
        )}
      </header>
      {problem && <ProblemBanner problem={problem} onAppSettings={onAppSettings} />}
      {shownError && (
        <div className="error-banner" role="alert">
          {shownError}
        </div>
      )}

      <div className="detail-grid">
        <div className="col-main">
          <Preview channel={channel} snapshot={snapshot} onStart={start} canStart={canStart} />
          <LiveControls channel={channel} />
        </div>
        <div className="col-side">
          <StreamUrls
            channel={channel}
            snapshot={snapshot}
            mode={urlMode}
            onMode={onUrlMode}
            onHttpsSettings={onHttpsSettings}
            onShowQr={onShowQr}
          />
          <ChannelCard channel={channel} />
        </div>
      </div>
    </main>
  );
}
