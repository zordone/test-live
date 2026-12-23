import { ChevronLeft, X } from 'lucide-react';
import { deviceHost } from '../../shared/format.ts';
import type { AppSnapshot } from '../../shared/ipc.ts';
import { Overlay } from './Overlay.tsx';
import { QrCode } from './QrCode.tsx';

/**
 * "Set up a device": a QR code to http://<Mac IP>/ca (plain HTTP: the device can't use HTTPS before it trusts the CA;
 * the IP, because every device resolves it) and the steps. The iOS steps are the ones verified in docs/spikes.md §1;
 * Android's come from its documentation.
 */
export function DeviceSetup({ snapshot }: { snapshot: AppSnapshot }) {
  const { server, ca } = snapshot;
  const url = `http://${deviceHost(server)}:${server.ports.http}/ca`;

  if (!ca.name || server.ports.https === null)
    return (
      <p className="notice">
        HTTPS is off{server.httpsError ? ` (${server.httpsError})` : ''}, so there is no certificate to install. Devices
        can still play the plain HTTP URLs.
      </p>
    );

  return (
    <div className="qr-layout">
      <div className="qr-box">
        <QrCode text={url} />
        <span className="qr-url mono">{url}</span>
      </div>
      <div className="qr-side">
        <div className="stack-2">
          <span className="section-title-bold">iPhone and iPad</span>
          <ol className="steps">
            <li>Scan the code with the Camera, or open the address in Safari.</li>
            <li>
              Allow the download of the <strong>configuration profile</strong>.
            </li>
            <li>
              Settings → <strong>Profile Downloaded</strong> → Install (asks for the passcode).
            </li>
            <li>
              Settings → General → About → <strong>Certificate Trust Settings</strong> → turn on full trust for “
              {ca.name}”.
            </li>
          </ol>
          <span className="desc">
            HTTPS streams then play without warnings. To undo: Settings → General → VPN & Device Management.
          </span>
        </div>
        <div className="stack-2">
          <span className="section-title-bold">Android</span>
          <ol className="steps">
            <li>Open the address in Chrome.</li>
            <li>
              Settings → Security → Encryption & credentials → <strong>Install a certificate</strong> → CA certificate,
              then pick the downloaded file.
            </li>
          </ol>
          <span className="desc">From Android’s documentation; not tested yet.</span>
        </div>
      </div>
    </div>
  );
}

interface DeviceSetupDialogProps {
  snapshot: AppSnapshot;
  /** The dialog it was opened from, to go back to; none when opened from the main view. */
  back?: { label: string; onBack: () => void };
  onClose: () => void;
}

export function DeviceSetupDialog({ snapshot, back, onClose }: DeviceSetupDialogProps) {
  return (
    <Overlay variant="dialog" labelledBy="ds-title" onClose={onClose}>
      <header className="overlay-head">
        {back && (
          <button className="btn ghost icon-btn-lg" aria-label={`Back to ${back.label}`} onClick={back.onBack}>
            <ChevronLeft size={18} aria-hidden />
          </button>
        )}
        <h2 id="ds-title" className="t-h3">
          Set up a device
        </h2>
        <button className="btn ghost icon-btn-lg" aria-label="Close" onClick={onClose}>
          <X size={18} aria-hidden />
        </button>
      </header>
      <div className="overlay-body">
        <DeviceSetup snapshot={snapshot} />
      </div>
    </Overlay>
  );
}
