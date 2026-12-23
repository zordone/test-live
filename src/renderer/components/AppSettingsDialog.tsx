import { QrCode as QrIcon, RotateCw, ShieldCheck, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { isValidPort, PORT_RANGE } from '../../shared/app-settings.ts';
import type { AppSnapshot, KeepAwakeMode } from '../../shared/ipc.ts';
import { Overlay } from './Overlay.tsx';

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
            offReason={ready ? (server.httpsError ? "Off: HTTPS isn't working (below)" : 'Off') : undefined}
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

/** Try again for HTTPS: restarts the listeners, which makes the certificate again (channels keep running). */
function RetryHttps() {
  const [busy, setBusy] = useState(false);
  return (
    <button
      className="btn secondary btn-md"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void window.testLive.retry().finally(() => setBusy(false));
      }}
    >
      <RotateCw size={14} aria-hidden />
      {busy ? 'Trying…' : 'Try again'}
    </button>
  );
}

/** Trust on this Mac: the local CA in the login keychain, so this Mac's browsers accept the HTTPS URLs. */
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
        <span className="desc">Browsers here need the local certificate too. macOS asks for your password once.</span>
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

/**
 * HTTPS: the one switch for every stream URL (the Stream URLs card and the QR codes follow it), and what it needs:
 * the local certificate trusted on this Mac and on each other device.
 */
function Https({
  snapshot,
  flash,
  onDeviceSetup,
}: {
  snapshot: AppSnapshot;
  flash: boolean;
  onDeviceSetup: () => void;
}) {
  const { settings, server, ca } = snapshot;
  const available = !server.ready || server.ports.https !== null;
  const on = settings.https && available;
  // HTTPS couldn't start (the certificate), or runs with a certificate that missed a network change.
  const problem = !available ? server.httpsError : on ? server.certError : null;
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (flash) section.current?.scrollIntoView({ block: 'nearest' });
  }, [flash]);
  // Switching HTTPS on reveals what it needs below the switch: bring that into view.
  const wasOn = useRef(on);
  useEffect(() => {
    if (on && !wasOn.current) section.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    wasOn.current = on;
  }, [on]);
  return (
    <section ref={section} className={flash ? 'stack-3 flash' : 'stack-3'} aria-labelledby="as-https">
      <div className="switch-row">
        <div className="switch-text">
          <span id="as-https" className="section-title-bold">
            HTTPS
          </span>
          <span className="desc">Only needed when the page that plays the stream is on HTTPS.</span>
        </div>
        <button
          className="switch"
          role="switch"
          aria-checked={on}
          aria-label="Use HTTPS"
          disabled={!available}
          data-autofocus={flash ? true : undefined}
          onClick={() => void window.testLive.setSettings({ https: !settings.https })}
        >
          <span className="knob" />
        </button>
      </div>
      {server.ready && (problem || !available) && (
        <div className="panel">
          <div className="panel-text">
            <span className="field-error" role="alert">
              {available ? problem : `HTTPS isn't working: ${problem ?? 'it is not running'}`}
            </span>
            <span className="desc">
              {available
                ? 'Devices on the new address get a certificate warning until it is renewed.'
                : 'Stream URLs use plain HTTP until it works.'}
            </span>
          </div>
          <RetryHttps />
        </div>
      )}
      {(on || ca.trustedOnMac) && <MacTrust snapshot={snapshot} />}
      {on && (
        <div className="panel">
          <div className="panel-text">
            <span className="section-title-bold">Other devices</span>
            <span className="desc">Each phone or tablet needs the local certificate once.</span>
          </div>
          <button className="btn secondary btn-lg" onClick={onDeviceSetup}>
            <QrIcon size={16} aria-hidden />
            Set up a device
          </button>
        </div>
      )}
    </section>
  );
}

interface AppSettingsDialogProps {
  snapshot: AppSnapshot;
  /** Open scrolled to a section (the Stream URLs card's HTTPS button). */
  scrollTo?: 'https';
  onDeviceSetup: () => void;
  onClose: () => void;
}

export function AppSettingsDialog({ snapshot, scrollTo, onDeviceSetup, onClose }: AppSettingsDialogProps) {
  const { settings, versions } = snapshot;
  return (
    <Overlay variant="dialog" labelledBy="as-title" onClose={onClose}>
      <header className="overlay-head">
        <h2 id="as-title" className="t-h3">
          App settings
        </h2>
        <button className="btn ghost icon-btn-lg" aria-label="Close" onClick={onClose}>
          <X size={18} aria-hidden />
        </button>
      </header>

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
          {settings.keepAwake !== 'off' && (
            <span className="port-status" data-testid="keep-awake-status">
              <span className={snapshot.keepingAwake ? 'status-dot' : 'status-dot status-idle'} />
              {snapshot.keepingAwake ? 'Keeping your Mac awake now.' : 'Your Mac can sleep now.'}
            </span>
          )}
        </fieldset>

        {/* Re-created when the saved ports change, so the fields show what is in use. */}
        <Ports key={`${settings.ports.http}-${settings.ports.https}`} snapshot={snapshot} />

        <Https snapshot={snapshot} flash={scrollTo === 'https'} onDeviceSetup={onDeviceSetup} />
      </div>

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
