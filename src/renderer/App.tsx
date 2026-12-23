import { Plus } from 'lucide-react';
import { useState } from 'react';
import { defaultPreset, newChannelId, type ChannelPreset } from '../shared/channel-preset.ts';
import type { UrlChoice } from '../shared/format.ts';
import type { AppSnapshot } from '../shared/ipc.ts';
import { AppSettingsDialog, type SettingsView } from './components/AppSettingsDialog.tsx';
import { ChannelDetail } from './components/ChannelDetail.tsx';
import { ChannelSheet } from './components/ChannelSheet.tsx';
import { QrDialog } from './components/QrDialog.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { useSnapshot } from './use-snapshot.ts';

type Sheet = { preset: ChannelPreset; isNew: boolean } | null;

/** The Control room: channel list on the left, the selected channel on the right, sheets and dialogs on top. */
export function ControlRoom({ snapshot }: { snapshot: AppSnapshot }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [qrOpen, setQrOpen] = useState(false);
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
        onAppSettings={() => setSettings('main')}
        onDeviceSetup={() => setSettings('device')}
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
          onShowQr={() => setQrOpen(true)}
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
      {settings && (
        <AppSettingsDialog snapshot={snapshot} view={settings} onView={setSettings} onClose={() => setSettings(null)} />
      )}
      {qrOpen && selected && (
        <QrDialog
          channel={selected}
          snapshot={snapshot}
          https={urls.https}
          onHttps={(https) => setUrls({ ...urls, https })}
          onClose={() => setQrOpen(false)}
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
