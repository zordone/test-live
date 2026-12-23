import { RotateCcw } from 'lucide-react';
import { presetsEqual } from '../../shared/channel-preset.ts';
import { dvrLabel, renditionsLabel } from '../../shared/format.ts';
import type { ChannelView } from '../../shared/ipc.ts';

/** What the channel streams: the running settings while it is on, else the saved ones. */
export function ChannelCard({ channel }: { channel: ChannelView }) {
  const p = channel.runningPreset ?? channel.preset;
  const pending = channel.runningPreset !== null && !presetsEqual(channel.runningPreset, channel.preset);
  return (
    <section className="card card-tight" aria-labelledby="card-title">
      <h2 id="card-title" className="t-h4">
        Channel
      </h2>
      <dl className="facts">
        <div>
          <dt>DVR</dt>
          <dd>{dvrLabel(p)}</dd>
        </div>
        <div>
          <dt>Segments</dt>
          <dd>{p.segmentDuration} s</dd>
        </div>
        <div>
          <dt>Renditions</dt>
          <dd>{renditionsLabel(p)}</dd>
        </div>
        <div>
          <dt>Frame rate</dt>
          <dd>{p.frameRate} fps</dd>
        </div>
        <div>
          <dt>Programs</dt>
          <dd>15 min, auto-advance</dd>
        </div>
      </dl>
      {pending && (
        <div className="pending tl-in">
          <span>Saved settings apply after a restart.</span>
          <button
            className="btn secondary btn-md"
            onClick={() => void window.testLive.saveChannel(channel.preset, 'restart')}
          >
            <RotateCcw size={14} aria-hidden />
            Restart to apply
          </button>
        </div>
      )}
      <span className="small-muted">Always on: HLS + DASH · subtitles EN, HU</span>
    </section>
  );
}
