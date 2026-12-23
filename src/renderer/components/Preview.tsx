import Hls from 'hls.js';
import { Play } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { PREVIEW_HEADER } from '../../shared/app-info.ts';
import { baseUrl, mmss } from '../../shared/format.ts';
import type { AppSnapshot, ChannelView } from '../../shared/ipc.ts';

/**
 * The preview player: hls.js on the channel's localhost URL. Its requests carry the preview header, so the app's own
 * window doesn't count as a player. `liveDurationInfinity: true`: hls.js's default ends playback in Safari at ~1 in
 * 4 outages (docs/engine.md, "Player behavior"), and the preview should behave like a well-configured client anyway.
 */
function PreviewPlayer({ src }: { src: string }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = video.current;
    if (!el) return;
    let hls: Hls | null = null;
    let retry: number | undefined;
    let disposed = false;
    const load = () => {
      hls?.destroy();
      const h = new Hls({
        liveDurationInfinity: true,
        // fMP4 needs no transmuxing; without a worker the strict CSP (no blob: scripts) is enough.
        enableWorker: false,
        // The preview is small: don't make the engine render 1080p for it.
        capLevelToPlayerSize: true,
        xhrSetup: (xhr) => xhr.setRequestHeader(PREVIEW_HEADER, '1'),
      });
      hls = h;
      h.on(Hls.Events.MANIFEST_PARSED, () => void el.play().catch(() => undefined));
      h.on(Hls.Events.ERROR, (_e, data) => {
        if (!data.fatal || disposed) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) h.recoverMediaError();
        else retry = window.setTimeout(() => !disposed && load(), 3000);
      });
      h.loadSource(src);
      h.attachMedia(el);
    };
    load();
    return () => {
      disposed = true;
      window.clearTimeout(retry);
      hls?.destroy();
    };
  }, [src]);
  // Muted: the beep at every program change would otherwise sound from the app (players hear it in the stream).
  return <video ref={video} data-testid="preview-video" muted playsInline autoPlay />;
}

interface PreviewProps {
  channel: ChannelView;
  snapshot: AppSnapshot;
  onStart: () => void;
  canStart: boolean;
}

export function Preview({ channel, snapshot, onStart, canStart }: PreviewProps) {
  const { live } = channel;
  const { server } = snapshot;
  const src =
    live && server.ready ? `${baseUrl(server, 'local')}/ch/${encodeURIComponent(channel.preset.id)}/master.m3u8` : null;
  return (
    <div className="preview">
      {/* A new player whenever the stream (re)starts on air: after Go live again players must reload. */}
      {src && live && <PreviewPlayer key={`${src}|${live.liveSince}`} src={src} />}

      {live?.status === 'outage' && (
        <div className="veil veil-dim tl-in">
          <span className="veil-title veil-title-warn">Encoder outage</span>
          <span className="veil-text">
            {/* Counts from the boundary where the outage took effect (00:00 until it does). */}
            No new segments · {mmss(live.outageSince === null ? 0 : snapshot.now - live.outageSince)}
          </span>
        </div>
      )}
      {live?.status === 'ended' && (
        <div className="veil veil-dark tl-in">
          <span className="veil-title">Stream ended</span>
          <span className="veil-text">ENDLIST sent · the DVR window stays seekable</span>
        </div>
      )}
      {channel.run === 'starting' && (
        <div className="veil tl-in">
          <span className="veil-off-text">Starting… rendering the first segments</span>
        </div>
      )}
      {channel.run === 'off' && (
        <div className="veil veil-off tl-in">
          <span className="veil-off-text">This channel is off air</span>
          <button className="btn primary btn-lg btn-strong" onClick={onStart} disabled={!canStart}>
            <Play size={16} fill="currentColor" aria-hidden />
            Start stream
          </button>
        </div>
      )}
    </div>
  );
}
