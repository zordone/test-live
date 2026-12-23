import { Check, Copy, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { baseUrl, streamUrls } from '../../shared/format.ts';
import type { AppSnapshot, ChannelView } from '../../shared/ipc.ts';
import { Overlay } from './Overlay.tsx';
import { QrCode } from './QrCode.tsx';

/**
 * A channel's stream URLs as QR codes, for phones and other devices: the Mac's IP (no `.local` name lookup, which
 * Android often can't do), over HTTP or HTTPS as App settings say.
 */
export function QrDialog({
  channel,
  snapshot,
  onClose,
}: {
  channel: ChannelView;
  snapshot: AppSnapshot;
  onClose: () => void;
}) {
  const { server, settings } = snapshot;
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(null), 1400);
    return () => window.clearTimeout(t);
  }, [copied]);

  const base = baseUrl(server, 'network', settings.https);
  const urls = streamUrls(base, channel.preset.id);
  const codes = [
    { kind: 'HLS', url: urls.hls },
    { kind: 'DASH', url: urls.dash },
  ];

  return (
    <Overlay variant="dialog" labelledBy="qr-title" onClose={onClose}>
      <header className="overlay-head">
        <div className="head-text">
          <h2 id="qr-title" className="t-h3">
            For other devices
          </h2>
          <span className="desc">Scan with a phone or tablet on the same network.</span>
        </div>
        <button className="btn ghost icon-btn-lg" aria-label="Close" onClick={onClose}>
          <X size={18} aria-hidden />
        </button>
      </header>
      <div className="overlay-body">
        <div className="qr-pair">
          {codes.map((c) => (
            <div key={c.kind} className="qr-box">
              <span className="url-kind">{c.kind}</span>
              <QrCode text={c.url} />
              <span className="qr-url mono">{c.url}</span>
              <button
                className={`btn ghost btn-md copy-btn ${copied === c.url ? 'copied' : ''}`}
                onClick={() => {
                  void window.testLive.copyText(c.url);
                  setCopied(c.url);
                }}
              >
                {copied === c.url ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
                {copied === c.url ? 'Copied' : 'Copy'}
              </button>
            </div>
          ))}
        </div>
      </div>
    </Overlay>
  );
}
