import { Check, Copy, QrCode as QrIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { baseUrl, streamUrls, type UrlChoice } from '../../shared/format.ts';
import type { AppSnapshot, ChannelView } from '../../shared/ipc.ts';
import { Segmented } from './Controls.tsx';

interface StreamUrlsProps {
  channel: ChannelView;
  snapshot: AppSnapshot;
  urls: UrlChoice;
  onUrls: (u: UrlChoice) => void;
  onShowQr: () => void;
}

const MODES = [
  { value: 'local', label: 'This Mac' },
  { value: 'network', label: 'Network' },
] as const;

/**
 * HLS + DASH URLs for this Mac (localhost) or other devices (the Mac's IP: plain HTTP by default, which works
 * everywhere; HTTPS for pages served over HTTPS).
 */
export function StreamUrls({ channel, snapshot, urls, onUrls, onShowQr }: StreamUrlsProps) {
  const { server } = snapshot;
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(null), 1400);
    return () => window.clearTimeout(t);
  }, [copied]);

  const network = urls.mode === 'network';
  const httpsOn = network && urls.https && server.ports.https !== null;
  const u = streamUrls(baseUrl(server, urls.mode, urls.https), channel.preset.id);
  const rows = [
    { kind: 'HLS', url: u.hls },
    { kind: 'DASH', url: u.dash },
  ];
  let note = 'Only on this Mac.';
  if (network) note = httpsOn ? 'Needs the local certificate.' : 'Works on any device.';

  return (
    <section className="card" aria-labelledby="urls-title">
      <div className="card-head card-head-center">
        <h2 id="urls-title" className="t-h4">
          Stream URLs
        </h2>
        <Segmented label="Address" options={MODES} value={urls.mode} onChange={(mode) => onUrls({ ...urls, mode })} />
      </div>
      {rows.map((r) => {
        const done = copied === r.url;
        return (
          <div key={r.kind} className="url-row">
            <span className="url-kind">{r.kind}</span>
            <span className="url-text mono" title={r.url} data-testid={`url-${r.kind.toLowerCase()}`}>
              {r.url}
            </span>
            <button
              className={`btn ghost btn-md copy-btn ${done ? 'copied' : ''}`}
              aria-label={`Copy the ${r.kind} URL`}
              onClick={() => {
                void window.testLive.copyText(r.url);
                setCopied(r.url);
              }}
            >
              {done ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
              {done ? 'Copied' : 'Copy'}
            </button>
          </div>
        );
      })}
      <div className="url-foot">
        <span>{note}</span>
        {network && (
          <>
            {server.ports.https !== null && (
              <label className="mini-switch">
                HTTPS
                <button
                  className="switch switch-sm"
                  role="switch"
                  aria-checked={urls.https}
                  aria-label="Use HTTPS"
                  onClick={() => onUrls({ ...urls, https: !urls.https })}
                >
                  <span className="knob" />
                </button>
              </label>
            )}
            <button className="btn secondary btn-md" onClick={onShowQr} disabled={!server.ready}>
              <QrIcon size={14} aria-hidden />
              QR code
            </button>
          </>
        )}
      </div>
    </section>
  );
}
