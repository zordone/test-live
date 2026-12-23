import { ChevronLeft, QrCode as QrIcon, ShieldCheck, X } from 'lucide-react';
import { useState } from 'react';
import { isValidPort, PORT_RANGE } from '../../shared/app-settings.ts';
import { deviceHost } from '../../shared/format.ts';
import type { AppSnapshot, KeepAwakeMode } from '../../shared/ipc.ts';
import { DeviceSetup } from './DeviceSetup.tsx';
import { Overlay } from './Overlay.tsx';

export type SettingsView = 'main' | 'device';

const KEEP_AWAKE: { id: KeepAwakeMode; title: string; desc: string }[] = [
  { id: 'off', title: 'Off', desc: 'Your Mac sleeps as usual. Live channels pause while it sleeps.' },
  { id: 'live', title: 'While a channel is live', desc: 'Stays awake until you stop every channel.' },
  {
    id: 'players',
    title: 'While players are watching',
    desc: 'Stays awake while channels are live, and lets the Mac sleep after 30 min with no players connected.',
  },
];

function PortStatus({ wanted, actual, offReason }: { wanted: number; actual: number | null; offReason?: string }) {
  let cls = 'status-dot';
  let text = 'Listening';
  if (actual === null) {
    cls += ' status-off';
    text = offReason ?? 'Not running';
  } else if (actual !== wanted) {
    cls += ' status-warn';
    text = `${wanted} is taken: listening on ${actual}`;
  }
  return (
    <span className="port-status">
      <span className={cls} />
      {text}
    </span>
  );
}

/** The two port fields. Applied on Enter or leaving the field: the listeners move at once (channels keep running). */
function Ports({ snapshot }: { snapshot: AppSnapshot }) {
  const { settings, server } = snapshot;
  const [http, setHttp] = useState(String(settings.ports.http));
  const [https, setHttps] = useState(String(settings.ports.https));
  const [error, setError] = useState<string | null>(null);

  const commit = () => {
    const ports = { http: Number(http), https: Number(https) };
    if (ports.http === settings.ports.http && ports.https === settings.ports.https) return setError(null);
    if (!isValidPort(ports.http) || !isValidPort(ports.https))
      return setError(`Ports are whole numbers from ${PORT_RANGE.min} to ${PORT_RANGE.max}.`);
    if (ports.http === ports.https) return setError('HTTP and HTTPS need different ports.');
    setError(null);
    void window.testLive.setSettings({ ports }).then((r) => !r.ok && setError(r.error));
  };
  const field = (id: string, label: string, value: string, onChange: (v: string) => void) => (
    <>
      <label htmlFor={id} className="field-label-plain">
        {label}
      </label>
      <input
        id={id}
        className="input input-mono"
        inputMode="numeric"
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
      />
    </>
  );
  const ready = server.ready;
  return (
    <div className="stack-3">
      <span className="section-title-bold">Ports</span>
      <div className="ports">
        <div className="stack-2" style={{ gap: 6 }}>
          {field('as-http', 'HTTP', http, setHttp)}
          <PortStatus wanted={settings.ports.http} actual={ready ? server.ports.http : null} />
        </div>
        <div className="stack-2" style={{ gap: 6 }}>
          {field('as-https', 'HTTPS', https, setHttps)}
          <PortStatus
            wanted={settings.ports.https}
            actual={ready ? server.ports.https : null}
            offReason={ready ? `Off: ${server.httpsError ?? 'HTTPS is not running'}` : undefined}
          />
        </div>
      </div>
      {error ? (
        <span className="field-error" role="alert">
          {error}
        </span>
      ) : (
        <span className="desc">
          If a port is taken when Test Live starts, it picks the next free one and shows it here.
        </span>
      )}
    </div>
  );
}

/** "Trust on this Mac": the local CA in the login keychain, so this Mac's browsers accept the HTTPS URLs. */
function MacTrust({ snapshot }: { snapshot: AppSnapshot }) {
  const { ca } = snapshot;
  const [error, setError] = useState<string | null>(null);
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>) => {
    setError(null);
    void fn().then((r) => !r.ok && setError(r.error ?? 'Failed.'));
  };
  return (
    <div className="panel">
      <div className="panel-text">
        <span className="section-title-bold">This Mac</span>
        <span className="desc">
          Trust the local certificate here too, so browsers on this Mac accept the HTTPS URLs. macOS asks for your
          password once.
        </span>
        {error && (
          <span className="field-error" role="alert">
            {error}
          </span>
        )}
      </div>
      {ca.trustedOnMac ? (
        <>
          <span className="trust-state">
            <ShieldCheck size={16} aria-hidden />
            Trusted
          </span>
          <button
            className="btn ghost btn-md"
            disabled={ca.busy}
            onClick={() => run(() => window.testLive.untrustCa())}
          >
            {ca.busy ? 'Waiting for macOS…' : 'Remove'}
          </button>
        </>
      ) : (
        <button
          className="btn secondary btn-lg"
          disabled={!ca.name || ca.busy}
          title={ca.name ? undefined : 'HTTPS is off: there is no local certificate'}
          onClick={() => run(() => window.testLive.trustCa())}
        >
          <ShieldCheck size={16} aria-hidden />
          {ca.busy ? 'Waiting for macOS…' : 'Trust on this Mac'}
        </button>
      )}
    </div>
  );
}

interface AppSettingsDialogProps {
  snapshot: AppSnapshot;
  view: SettingsView;
  onView: (v: SettingsView) => void;
  onClose: () => void;
}

export function AppSettingsDialog({ snapshot, view, onView, onClose }: AppSettingsDialogProps) {
  const { settings, server, versions } = snapshot;
  return (
    <Overlay variant="dialog" labelledBy="as-title" onClose={onClose}>
      <header className="overlay-head">
        {view === 'device' && (
          <button className="btn ghost icon-btn-lg" aria-label="Back to app settings" onClick={() => onView('main')}>
            <ChevronLeft size={18} aria-hidden />
          </button>
        )}
        <h2 id="as-title" className="t-h3">
          {view === 'device' ? 'Set up a device' : 'App settings'}
        </h2>
        <button className="btn ghost icon-btn-lg" aria-label="Close" onClick={onClose}>
          <X size={18} aria-hidden />
        </button>
      </header>

      {view === 'device' ? (
        <div className="overlay-body">
          <DeviceSetup snapshot={snapshot} />
        </div>
      ) : (
        <div className="overlay-body">
          <fieldset className="options">
            <legend className="section-title-bold">Keep Mac awake</legend>
            {KEEP_AWAKE.map((o) => (
              <label key={o.id} className={settings.keepAwake === o.id ? 'option checked' : 'option'}>
                <input
                  type="radio"
                  name="keep-awake"
                  checked={settings.keepAwake === o.id}
                  onChange={() => void window.testLive.setSettings({ keepAwake: o.id })}
                />
                <span className="option-text">
                  <span className="option-title">{o.title}</span>
                  <span className="desc">{o.desc}</span>
                </span>
              </label>
            ))}
          </fieldset>

          {/* Re-created when the saved ports change, so the fields show what is in use. */}
          <Ports key={`${settings.ports.http}-${settings.ports.https}`} snapshot={snapshot} />

          <div className="panel">
            <div className="panel-text">
              <span className="section-title-bold">Phones and other devices</span>
              <span className="desc">
                Streams are reachable at <span className="host">{deviceHost(server) || '…'}</span> on your network. For
                HTTPS, each device needs the local certificate once.
              </span>
            </div>
            <button className="btn secondary btn-lg" onClick={() => onView('device')}>
              <QrIcon size={16} aria-hidden />
              Set up a device
            </button>
          </div>

          <MacTrust snapshot={snapshot} />
        </div>
      )}

      <footer className="overlay-foot">
        <span className="version foot-left">
          Test Live {versions.app} · FFmpeg {versions.ffmpeg ?? 'not found'}
        </span>
        <button className="btn primary btn-lg btn-strong" onClick={onClose} style={{ padding: '0 var(--space-6)' }}>
          Done
        </button>
      </footer>
    </Overlay>
  );
}
