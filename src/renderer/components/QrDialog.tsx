import { Check, Copy, QrCode as QrIcon, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { baseUrl, streamUrls } from '../../shared/format.ts';
import type { AppSnapshot, ChannelView } from '../../shared/ipc.ts';
import { Overlay } from './Overlay.tsx';
import { QrCode } from './QrCode.tsx';

/**
 * A channel's stream URLs as QR codes, for phones and other devices. By default the address that always works: plain
 * HTTP on the Mac's IP (no certificate needed, no `.local` name lookup, which Android often can't do). "Use HTTPS" is
 * for pages served over HTTPS, which can't load plain HTTP streams; the device then needs the local certificate.
 */
export function QrDialog({
  channel,
  snapshot,
  https,
  onHttps,
  onDeviceSetup,
  onClose,
}: {
  channel: ChannelView;
  snapshot: AppSnapshot;
  /** Shared with the Stream URLs card. */
  https: boolean;
  onHttps: (https: boolean) => void;
  onDeviceSetup: () => void;
  onClose: () => void;
}) {
  const { server } = snapshot;
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(null), 1400);
    return () => window.clearTimeout(t);
  }, [copied]);

  const httpsAvailable = server.ports.https !== null;
  const base = baseUrl(server, 'network', https);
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
          <span className="desc">{channel.preset.name}: scan with a phone or tablet on the same network.</span>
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
        {httpsAvailable && (
          <div className="stack-3 panel-plain">
            <div className="switch-row">
              <div className="switch-text">
                <span className="section-title">Use HTTPS</span>
                <span className="desc">Only needed when the page that plays the stream is on HTTPS.</span>
              </div>
              <button
                className="switch"
                role="switch"
                aria-checked={https}
                aria-label="Use HTTPS"
                onClick={() => onHttps(!https)}
              >
                <span className="knob" />
              </button>
            </div>
            {https && (
              <div className="panel reveal">
                <div className="panel-text">
                  <span className="desc">Each device needs the local certificate once.</span>
                </div>
                <button className="btn secondary btn-lg" onClick={onDeviceSetup}>
                  <QrIcon size={16} aria-hidden />
                  Set up a device
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </Overlay>
  );
}
