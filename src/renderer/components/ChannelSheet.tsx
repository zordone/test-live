import { ChevronRight, Play, RotateCcw, X } from 'lucide-react';
import { useState } from 'react';
import {
  DVR_WINDOW_MINUTES,
  FRAME_RATES,
  MAX_NAME_LENGTH,
  RENDITION_LADDER,
  SEGMENT_DURATIONS,
  type ChannelPreset,
  type OverlayToggles,
} from '../../shared/channel-preset.ts';
import { advancedSummary, windowLabel } from '../../shared/format.ts';
import type { SaveMode } from '../../shared/ipc.ts';
import { Overlay } from './Overlay.tsx';

interface ChannelSheetProps {
  /** The channel to edit, or a fresh preset for a new one. */
  initial: ChannelPreset;
  isNew: boolean;
  /** The channel is running: its settings are locked until it restarts ("Restart to apply"). */
  running: boolean;
  onClose: () => void;
  onSaved: (id: string) => void;
}

const OVERLAY_CHIPS: [keyof OverlayToggles, string][] = [
  ['clock', 'Clock'],
  ['rendition', 'Rendition'],
  ['program', 'Program'],
  ['segment', 'Segment #'],
];

/** Channel settings: name, DVR, overlay; Advanced: segment duration, frame rate, renditions. */
export function ChannelSheet({ initial, isNew, running, onClose, onSaved }: ChannelSheetProps) {
  const [draft, setDraft] = useState<ChannelPreset>(() => structuredClone(initial));
  const [advanced, setAdvanced] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<ChannelPreset>) => setDraft((d) => ({ ...d, ...patch }));
  const nameOk = draft.name.trim() !== '';

  const save = async (mode: SaveMode) => {
    setBusy(true);
    setError(null);
    const r = await window.testLive.saveChannel({ ...draft, name: draft.name.trim() }, mode);
    setBusy(false);
    if (!r.ok) return setError(r.error);
    onSaved(draft.id);
    onClose();
  };
  const remove = async () => {
    if (!confirmDelete) return setConfirmDelete(true);
    const r = await window.testLive.deleteChannel(draft.id);
    if (!r.ok) return setError(r.error);
    onClose();
  };

  const toggleRendition = (id: ChannelPreset['renditions'][number]) => {
    const on = draft.renditions.includes(id);
    if (on && draft.renditions.length === 1) return; // at least one
    set({
      renditions: RENDITION_LADDER.map((r) => r.id).filter((r) => (r === id ? !on : draft.renditions.includes(r))),
    });
  };

  return (
    <Overlay variant="sheet" labelledBy="sheet-title" onClose={onClose}>
      <header className="overlay-head">
        <h2 id="sheet-title" className="t-h3">
          {isNew ? 'New channel' : 'Channel settings'}
        </h2>
        <button className="btn ghost round-btn" aria-label="Close" onClick={onClose}>
          <X size={18} aria-hidden />
        </button>
      </header>

      <div className="overlay-body">
        {running && (
          <p className="notice">
            This channel is live, so its stream settings are locked. Save keeps your changes for the next start; Restart
            to apply restarts it now (players need to reload).
          </p>
        )}
        <div className="field">
          <label htmlFor="cs-name" className="field-label">
            Name
          </label>
          <input
            id="cs-name"
            className="input"
            value={draft.name}
            maxLength={MAX_NAME_LENGTH}
            placeholder="e.g. DVR test"
            aria-invalid={!nameOk}
            data-autofocus={isNew ? '' : undefined}
            onChange={(e) => set({ name: e.target.value })}
          />
        </div>

        <div className="stack-3">
          <div className="switch-row">
            <div className="switch-text">
              <span className="section-title">DVR (timeshift)</span>
              <span className="desc">
                {draft.dvr.enabled
                  ? 'Viewers can seek back within the window.'
                  : 'Off: a 60 s live window, like most non-DVR streams.'}
              </span>
            </div>
            <button
              className="switch"
              role="switch"
              aria-checked={draft.dvr.enabled}
              aria-label="DVR"
              onClick={() => set({ dvr: { ...draft.dvr, enabled: !draft.dvr.enabled } })}
            >
              <span className="knob" />
            </button>
          </div>
          {draft.dvr.enabled && (
            <div className="slider-row reveal">
              <label htmlFor="cs-win" className="field-label-plain">
                Window
              </label>
              <input
                id="cs-win"
                type="range"
                min={DVR_WINDOW_MINUTES.min}
                max={DVR_WINDOW_MINUTES.max}
                step={DVR_WINDOW_MINUTES.step}
                value={draft.dvr.windowMinutes}
                onChange={(e) => set({ dvr: { ...draft.dvr, windowMinutes: Number(e.target.value) } })}
              />
              <span className="slider-value">{windowLabel(draft.dvr.windowMinutes)}</span>
            </div>
          )}
        </div>

        <div className="stack-3">
          <span className="section-title">Burned-in info</span>
          <div className="chips">
            {OVERLAY_CHIPS.map(([key, label]) => (
              <button
                key={key}
                className="chip"
                aria-pressed={draft.overlay[key]}
                onClick={() => set({ overlay: { ...draft.overlay, [key]: !draft.overlay[key] } })}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <p className="desc">Always included: HLS + DASH from the same segments, subtitles in English and Hungarian.</p>

        <div className="advanced">
          <button className="btn ghost advanced-toggle" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
            <ChevronRight size={18} className={advanced ? 'chev chev-open' : 'chev'} aria-hidden />
            Advanced
            <span className="advanced-summary">{advancedSummary(draft)}</span>
          </button>
          {advanced && (
            <div className="stack-3 reveal" style={{ gap: 'var(--space-5)' }}>
              <div className="two-groups">
                <div className="stack-2">
                  <span className="field-label-plain" id="seg-label">
                    Segment duration
                  </span>
                  <div className="chip-row" role="group" aria-labelledby="seg-label">
                    {SEGMENT_DURATIONS.map((v) => (
                      <button
                        key={v}
                        className="chip chip-square"
                        aria-pressed={draft.segmentDuration === v}
                        onClick={() => set({ segmentDuration: v })}
                      >
                        {v} s
                      </button>
                    ))}
                  </div>
                </div>
                <div className="stack-2">
                  <span className="field-label-plain" id="fps-label">
                    Frame rate
                  </span>
                  <div className="chip-row" role="group" aria-labelledby="fps-label">
                    {FRAME_RATES.map((v) => (
                      <button
                        key={v}
                        className="chip chip-square"
                        aria-pressed={draft.frameRate === v}
                        onClick={() => set({ frameRate: v })}
                      >
                        {v}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <div className="stack-2">
                <span className="field-label-plain">Renditions</span>
                <div className="ladder">
                  {RENDITION_LADDER.map((r) => (
                    <label key={r.id} className="rung">
                      <input
                        type="checkbox"
                        checked={draft.renditions.includes(r.id)}
                        onChange={() => toggleRendition(r.id)}
                      />
                      <span className="rung-res">{r.id}</span>
                      <span className="rung-rate mono">{(r.bitrate / 1e6).toFixed(1)} Mbps</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </div>

      <footer className="overlay-foot">
        {isNew ? (
          <button className="btn ghost btn-lg foot-left" onClick={onClose}>
            Cancel
          </button>
        ) : (
          <>
            <button className="btn ghost btn-lg danger-text foot-left" onClick={() => void remove()}>
              {confirmDelete ? 'Click again to delete' : 'Delete'}
            </button>
            <button className="btn ghost btn-lg" onClick={onClose}>
              Cancel
            </button>
          </>
        )}
        <button className="btn secondary btn-lg" disabled={!nameOk || busy} onClick={() => void save('save')}>
          Save
        </button>
        {running ? (
          <button
            className="btn primary btn-lg btn-strong"
            disabled={!nameOk || busy}
            onClick={() => void save('restart')}
          >
            <RotateCcw size={14} aria-hidden />
            Restart to apply
          </button>
        ) : (
          <button
            className="btn primary btn-lg btn-strong"
            disabled={!nameOk || busy}
            onClick={() => void save('start')}
          >
            <Play size={14} fill="currentColor" aria-hidden />
            Save and start
          </button>
        )}
      </footer>
    </Overlay>
  );
}
