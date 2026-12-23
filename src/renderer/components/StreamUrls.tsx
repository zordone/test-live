import { AlertTriangle, Check, Copy, QrCode as QrIcon, Settings } from 'lucide-react';
import { useEffect, useState } from 'react';
import { baseUrl, streamUrls, urlNotices, type AddressMode } from '../../shared/format.ts';
import type { AppSnapshot, ChannelView } from '../../shared/ipc.ts';
import { Segmented } from './Controls.tsx';

interface StreamUrlsProps {
  channel: ChannelView;
  snapshot: AppSnapshot;
  mode: AddressMode;
  onMode: (m: AddressMode) => void;
  /** Opens App settings at its HTTPS section: the one place HTTPS is switched and set up. */
  onHttpsSettings: () => void;
  onShowQr: () => void;
}

const MODES = [
  { value: 'local', label: 'This Mac' },
  { value: 'network', label: 'Network' },
] as const;

/**
 * HLS + DASH URLs for this Mac (localhost) or other devices (the Mac's IP). HTTP or HTTPS follows the app setting; the
 * HTTPS button shows it and opens App settings there.
 */
export function StreamUrls({ channel, snapshot, mode, onMode, onHttpsSettings, onShowQr }: StreamUrlsProps) {
  const { server, settings } = snapshot;
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(null), 1400);
    return () => window.clearTimeout(t);
  }, [copied]);

  const network = mode === 'network';
  const httpsOn = settings.https && server.ports.https !== null;
  const u = streamUrls(baseUrl(server, mode, settings.https), channel.preset.id);
  const rows = [
    { kind: 'HLS', url: u.hls },
    { kind: 'DASH', url: u.dash },
  ];

  return (
    <section className="card" aria-labelledby="urls-title">
      <div className="card-head card-head-center">
        <h2 id="urls-title" className="t-h4">
          Stream URLs
        </h2>
        <Segmented label="Address" options={MODES} value={mode} onChange={onMode} />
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
      {urlNotices(server, settings).map((n) => (
        <p key={n} className="url-notice" role="status">
          <AlertTriangle size={14} aria-hidden />
          {n}
        </p>
      ))}
      <div className="url-foot">
        <span>{network ? 'On your network.' : 'Only on this Mac.'}</span>
        <button className="btn secondary btn-md" onClick={onHttpsSettings} title="HTTPS settings">
          <Settings size={14} aria-hidden />
          {httpsOn ? 'HTTPS on' : 'HTTPS off'}
        </button>
        {network && (
          <button className="btn secondary btn-md" onClick={onShowQr} disabled={!server.ready}>
            <QrIcon size={14} aria-hidden />
            QR code
          </button>
        )}
      </div>
    </section>
  );
}
