import { useState } from 'react';
import type { AppSnapshot } from '../../shared/ipc.ts';
import { QrCode } from './QrCode.tsx';

/** Host chips: `<hostname>.local` first, then each IP (Android often can't resolve `.local`). */
export function HostChips({
  hosts,
  value,
  onChange,
}: {
  hosts: string[];
  value: string;
  onChange: (h: string) => void;
}) {
  return (
    <div className="chips" role="group" aria-label="Address">
      {hosts.map((h) => (
        <button key={h} className="chip chip-sm mono" aria-pressed={value === h} onClick={() => onChange(h)}>
          {h}
        </button>
      ))}
    </div>
  );
}

/**
 * "Set up a device": a QR code to http://…/ca (plain HTTP: the device can't use HTTPS before it trusts the CA) and
 * the steps. The iOS steps are the ones verified in docs/spikes.md §1; Android's come from its documentation.
 */
export function DeviceSetup({ snapshot }: { snapshot: AppSnapshot }) {
  const { server, ca } = snapshot;
  const hosts = [server.hostname, ...server.addresses].filter(Boolean);
  const [picked, setPicked] = useState<string | null>(null);
  const host = picked && hosts.includes(picked) ? picked : (hosts[0] ?? 'localhost');
  const url = `http://${host}:${server.ports.http}/ca`;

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
        <HostChips hosts={hosts} value={host} onChange={setPicked} />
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
            <li>Open the address in Chrome (the IP address if the .local name doesn’t load).</li>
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
