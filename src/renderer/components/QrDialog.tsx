import { X } from 'lucide-react';
import { useState } from 'react';
import { baseUrl, streamUrls, testPageUrl } from '../../shared/format.ts';
import type { AppSnapshot, ChannelView } from '../../shared/ipc.ts';
import { HostChips } from './DeviceSetup.tsx';
import { Overlay } from './Overlay.tsx';
import { QrCode } from './QrCode.tsx';

type What = 'hls' | 'dash' | 'page';
const WHAT: [What, string][] = [
  ['hls', 'HLS'],
  ['dash', 'DASH'],
  ['page', 'Test page'],
];

/** A channel's network URL as a QR code, for a phone: HLS, DASH or the test page; by name or IP; HTTPS or HTTP. */
export function QrDialog({
  channel,
  snapshot,
  onClose,
}: {
  channel: ChannelView;
  snapshot: AppSnapshot;
  onClose: () => void;
}) {
  const { server } = snapshot;
  const hosts = [server.hostname, ...server.addresses].filter(Boolean);
  const [what, setWhat] = useState<What>('hls');
  const [picked, setPicked] = useState<string | null>(null);
  const [scheme, setScheme] = useState<'https' | 'http'>(server.ports.https !== null ? 'https' : 'http');
  const host = picked && hosts.includes(picked) ? picked : (hosts[0] ?? 'localhost');
  const base = baseUrl(server, 'network', { host, scheme });
  const urls = streamUrls(base, channel.preset.id);
  const url = what === 'page' ? testPageUrl(base, channel.preset.id, 'hls') : urls[what];
  const httpsOn = base.startsWith('https:');

  return (
    <Overlay variant="dialog" labelledBy="qr-title" onClose={onClose}>
      <header className="overlay-head">
        <h2 id="qr-title" className="t-h3">
          {channel.preset.name} on a device
        </h2>
        <button className="btn ghost round-btn" aria-label="Close" onClick={onClose}>
          <X size={18} aria-hidden />
        </button>
      </header>
      <div className="overlay-body">
        <div className="qr-layout">
          <div className="qr-box">
            <QrCode text={url} />
            <span className="qr-url mono">{url}</span>
          </div>
          <div className="qr-side">
            <div className="chips" role="group" aria-label="Open">
              {WHAT.map(([id, label]) => (
                <button key={id} className="chip chip-sm" aria-pressed={what === id} onClick={() => setWhat(id)}>
                  {label}
                </button>
              ))}
            </div>
            <HostChips hosts={hosts} value={host} onChange={setPicked} />
            {server.ports.https !== null && (
              <div className="chips" role="group" aria-label="Scheme">
                {(['https', 'http'] as const).map((s) => (
                  <button key={s} className="chip chip-sm" aria-pressed={scheme === s} onClick={() => setScheme(s)}>
                    {s.toUpperCase()}
                  </button>
                ))}
              </div>
            )}
            <span className="desc">
              {httpsOn
                ? 'HTTPS needs the local certificate on the device once: Settings → Set up a device.'
                : 'Plain HTTP works without the certificate.'}{' '}
              {what === 'dash' && 'Safari on iPhone can’t play DASH by itself: use the test page (Shaka).'}
            </span>
            <button
              className="btn secondary btn-md"
              style={{ alignSelf: 'flex-start' }}
              onClick={() => void window.testLive.copyText(url)}
            >
              Copy address
            </button>
          </div>
        </div>
      </div>
    </Overlay>
  );
}
