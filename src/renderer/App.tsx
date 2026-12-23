import { Plus } from 'lucide-react';
import { useState } from 'react';
import { defaultPreset, newChannelId, type ChannelPreset } from '../shared/channel-preset.ts';
import type { UrlChoice } from '../shared/format.ts';
import type { AppSnapshot } from '../shared/ipc.ts';
import { AppSettingsDialog } from './components/AppSettingsDialog.tsx';
import { ChannelDetail } from './components/ChannelDetail.tsx';
import { ChannelSheet } from './components/ChannelSheet.tsx';
import { DeviceSetupDialog } from './components/DeviceSetup.tsx';
import { QrDialog } from './components/QrDialog.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { useSnapshot } from './use-snapshot.ts';

type Sheet = { preset: ChannelPreset; isNew: boolean } | null;
/** The one dialog open on top of the Control room. Set up a device remembers where it was opened from. */
type Dialog = null | 'settings' | 'qr' | { device: 'main' | 'settings' | 'qr' };

/** The Control room: channel list on the left, the selected channel on the right, sheets and dialogs on top. */
export function ControlRoom({ snapshot }: { snapshot: AppSnapshot }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const close = () => setDialog(null);
  const device = typeof dialog === 'object' && dialog ? dialog.device : null;
  const [urls, setUrls] = useState<UrlChoice>({ mode: 'local', https: false });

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
        onAppSettings={() => setDialog('settings')}
        onDeviceSetup={() => setDialog({ device: 'main' })}
      />
      {snapshot.server.error && !selected && (
        <main className="detail">
          <div className="error-banner" role="alert">
            {snapshot.server.error}
          </div>
        </main>
      )}
      {selected ? (
        <ChannelDetail
          channel={selected}
          snapshot={snapshot}
          urls={urls}
          onUrls={setUrls}
          onSettings={() => setSheet({ preset: selected.preset, isNew: false })}
          onShowQr={() => setDialog('qr')}
        />
      ) : (
        !snapshot.server.error && (
          <main className="detail">
            <div className="empty">
              <span>No channels yet.</span>
              <button className="btn primary btn-lg btn-strong" onClick={newChannel}>
                <Plus size={16} aria-hidden />
                New channel
              </button>
            </div>
          </main>
        )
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
      {dialog === 'settings' && (
        <AppSettingsDialog
          snapshot={snapshot}
          onDeviceSetup={() => setDialog({ device: 'settings' })}
          onClose={close}
        />
      )}
      {dialog === 'qr' && selected && (
        <QrDialog
          channel={selected}
          snapshot={snapshot}
          https={urls.https}
          onHttps={(https) => setUrls({ ...urls, https })}
          onDeviceSetup={() => setDialog({ device: 'qr' })}
          onClose={close}
        />
      )}
      {device && (
        <DeviceSetupDialog
          snapshot={snapshot}
          back={
            device === 'settings'
              ? { label: 'app settings', onBack: () => setDialog('settings') }
              : device === 'qr' && selected
                ? { label: 'the QR codes', onBack: () => setDialog('qr') }
                : undefined
          }
          onClose={close}
        />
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
