import { Plus } from 'lucide-react';
import { useState } from 'react';
import { defaultPreset, newChannelId, type ChannelPreset } from '../shared/channel-preset.ts';
import type { AddressMode } from '../shared/format.ts';
import type { AppSnapshot } from '../shared/ipc.ts';
import { AppSettingsDialog } from './components/AppSettingsDialog.tsx';
import { ChannelDetail } from './components/ChannelDetail.tsx';
import { ChannelSheet } from './components/ChannelSheet.tsx';
import { DeviceSetupDialog } from './components/DeviceSetup.tsx';
import { ProblemBanner } from './components/ProblemBanner.tsx';
import { QrDialog } from './components/QrDialog.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { useSnapshot } from './use-snapshot.ts';

type Sheet = { preset: ChannelPreset; isNew: boolean } | null;
/**
 * The one dialog open on top of the Control room. App settings can open scrolled to its HTTPS section (the Stream URLs
 * card's HTTPS button); Set up a device opens from there and goes back to it.
 */
type Dialog = null | { settings: 'top' | 'https' } | 'qr' | 'device';

/** The Control room: channel list on the left, the selected channel on the right, sheets and dialogs on top. */
export function ControlRoom({ snapshot }: { snapshot: AppSnapshot }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const close = () => setDialog(null);
  const settingsAt = typeof dialog === 'object' && dialog ? dialog.settings : null;
  const [urlMode, setUrlMode] = useState<AddressMode>('local');

  const selected = snapshot.channels.find((c) => c.preset.id === selectedId) ?? snapshot.channels[0] ?? null;
  const newChannel = () => setSheet({ preset: defaultPreset(newChannelId(), ''), isNew: true });
  const sheetChannel = sheet && snapshot.channels.find((c) => c.preset.id === sheet.preset.id);

  return (
    <div className="app on-dark">
      <div className="titlebar" />
      <Sidebar
        snapshot={snapshot}
        selectedId={selected?.preset.id ?? null}
        onSelect={setSelectedId}
        onNewChannel={newChannel}
        onAppSettings={() => setDialog({ settings: 'top' })}
      />
      {selected ? (
        <ChannelDetail
          channel={selected}
          snapshot={snapshot}
          urlMode={urlMode}
          onUrlMode={setUrlMode}
          onAppSettings={() => setDialog({ settings: 'top' })}
          onHttpsSettings={() => setDialog({ settings: 'https' })}
          onSettings={() => setSheet({ preset: selected.preset, isNew: false })}
          onShowQr={() => setDialog('qr')}
        />
      ) : (
        <main className="detail">
          {snapshot.server.problem && (
            <ProblemBanner problem={snapshot.server.problem} onAppSettings={() => setDialog({ settings: 'top' })} />
          )}
          <div className="empty">
            <span>No channels yet.</span>
            <button className="btn primary btn-lg btn-strong" onClick={newChannel}>
              <Plus size={16} aria-hidden />
              New channel
            </button>
          </div>
        </main>
      )}

      {sheet && (
        <ChannelSheet
          initial={sheet.preset}
          isNew={sheet.isNew}
          running={sheetChannel?.run === 'on'}
          onClose={() => setSheet(null)}
          onSaved={setSelectedId}
        />
      )}
      {settingsAt && (
        <AppSettingsDialog
          snapshot={snapshot}
          scrollTo={settingsAt === 'https' ? 'https' : undefined}
          onDeviceSetup={() => setDialog('device')}
          onClose={close}
        />
      )}
      {dialog === 'qr' && selected && <QrDialog channel={selected} snapshot={snapshot} onClose={close} />}
      {dialog === 'device' && (
        <DeviceSetupDialog snapshot={snapshot} onBack={() => setDialog({ settings: 'https' })} onClose={close} />
      )}
    </div>
  );
}

export function App() {
  const snapshot = useSnapshot();
  if (!snapshot)
    return (
      <div className="app on-dark">
        <div className="titlebar" />
        <aside className="sidebar" />
        <main className="detail">
          <div className="empty">Starting Test Live…</div>
        </main>
      </div>
    );
  return <ControlRoom snapshot={snapshot} />;
}
