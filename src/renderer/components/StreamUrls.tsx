import { Check, Copy, QrCode as QrIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { baseUrl, streamUrls, type AddressMode } from '../../shared/format.ts';
import type { AppSnapshot, ChannelView } from '../../shared/ipc.ts';

interface StreamUrlsProps {
  channel: ChannelView;
  snapshot: AppSnapshot;
  mode: AddressMode;
  onMode: (m: AddressMode) => void;
  onShowQr: () => void;
}

/** HLS + DASH URLs for this Mac (plain HTTP, localhost) or the network (HTTPS on `<hostname>.local`). */
export function StreamUrls({ channel, snapshot, mode, onMode, onShowQr }: StreamUrlsProps) {
  const { server } = snapshot;
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(null), 1400);
    return () => window.clearTimeout(t);
  }, [copied]);

  const urls = streamUrls(baseUrl(server, mode), channel.preset.id);
  const rows = [
    { kind: 'HLS', url: urls.hls },
    { kind: 'DASH', url: urls.dash },
  ];
  let note: string;
  if (mode === 'local') note = 'Plain HTTP, only on this Mac.';
  else if (server.ports.https !== null) note = `HTTPS on ${server.hostname}, for phones and other devices.`;
  else note = `Plain HTTP on ${server.hostname || 'the network'}: HTTPS is off.`;

  return (
    <section className="card" aria-labelledby="urls-title">
      <div className="card-head card-head-center">
        <h2 id="urls-title" className="t-h4">
          Stream URLs
        </h2>
        <div className="seg-group" role="group" aria-label="Address">
          <button className="btn seg" aria-pressed={mode === 'local'} onClick={() => onMode('local')}>
            This Mac
          </button>
          <button className="btn seg" aria-pressed={mode === 'network'} onClick={() => onMode('network')}>
            Network
          </button>
        </div>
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
        {mode === 'network' && (
          <button className="btn secondary btn-md" onClick={onShowQr} disabled={!server.ready}>
            <QrIcon size={14} aria-hidden />
            QR code
          </button>
        )}
      </div>
    </section>
  );
}
