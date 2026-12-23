import { Lock, Plus, Radio, SlidersHorizontal } from 'lucide-react';
import { presetSummary } from '../../shared/format.ts';
import type { AppSnapshot, ChannelView } from '../../shared/ipc.ts';

interface SidebarProps {
  snapshot: AppSnapshot;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onNewChannel: () => void;
  onAppSettings: () => void;
  onDeviceSetup: () => void;
}

/** The dot next to a channel: pulsing green while live, amber in an outage, light when ended, dim when off. */
function dotClass(ch: ChannelView): string {
  if (!ch.live) return 'dot';
  if (ch.live.status === 'outage') return 'dot dot-outage';
  if (ch.live.status === 'ended') return 'dot dot-ended';
  return 'dot dot-live pulse';
}

export function Sidebar({ snapshot, selectedId, onSelect, onNewChannel, onAppSettings, onDeviceSetup }: SidebarProps) {
  const { server } = snapshot;
  const host = server.hostname || 'starting…';
  return (
    <aside className="sidebar">
      <div className="brand">
        <span className="brand-mark">
          <Radio size={18} strokeWidth={2.5} aria-hidden />
        </span>
        <span className="brand-name">Test Live</span>
        <button className="btn ghost icon-btn muted-icon" aria-label="App settings" onClick={onAppSettings}>
          <SlidersHorizontal size={18} aria-hidden />
        </button>
      </div>

      <nav className="channels" aria-label="Channels">
        <div className="channels-head">
          <span className="eyebrow">Channels</span>
          <button className="btn ghost icon-btn fg-icon" aria-label="New channel" onClick={onNewChannel}>
            <Plus size={18} aria-hidden />
          </button>
        </div>
        {snapshot.channels.map((ch) => (
          <button
            key={ch.preset.id}
            className="btn ghost channel-item"
            aria-current={ch.preset.id === selectedId ? 'page' : undefined}
            onClick={() => onSelect(ch.preset.id)}
          >
            <span className={dotClass(ch)} aria-hidden />
            <span className="channel-text">
              <span className="channel-name">{ch.preset.name}</span>
              <span className="channel-meta">{presetSummary(ch.preset)}</span>
            </span>
          </button>
        ))}
      </nav>

      <button className="network-footer" onClick={onDeviceSetup} title="Set up a device">
        <span className="network-title">
          <Lock size={14} aria-hidden style={{ flex: 'none' }} />
          <span>{server.ready ? `Network on · ${host}` : 'Network starting…'}</span>
        </span>
        <span className="small-muted">Phones on your network need the local certificate once.</span>
      </button>
    </aside>
  );
}
