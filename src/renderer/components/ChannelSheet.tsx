import { ChevronRight, X } from 'lucide-react';
import { useState } from 'react';
import {
  DVR_WINDOW_MINUTES,
  FRAME_RATES,
  MAX_NAME_LENGTH,
  presetsEqual,
  RENDITION_LADDER,
  SEGMENT_DURATIONS,
  type ChannelPreset,
  type OverlayToggles,
} from '../../shared/channel-preset.ts';
import { advancedSummary, windowLabel } from '../../shared/format.ts';
import { Range, Segmented, ToggleChip } from './Controls.tsx';
import { Overlay } from './Overlay.tsx';

interface ChannelSheetProps {
  /** The channel to edit, or a fresh preset for a new one. */
  initial: ChannelPreset;
  isNew: boolean;
  /** The channel is running: changed stream settings apply by restarting it ("Save and restart"). */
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

  const name = draft.name.trim();
  const changed = isNew || !presetsEqual({ ...draft, name }, initial);
  // A rename alone doesn't touch the stream: only changed stream settings need a restart.
  const needsRestart = running && !presetsEqual({ ...draft, name: initial.name }, initial);

  const save = async () => {
    setBusy(true);
    setError(null);
    const r = await window.testLive.saveChannel({ ...draft, name }, needsRestart ? 'restart' : 'save');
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
        <button className="btn ghost icon-btn-lg" aria-label="Close" onClick={onClose}>
          <X size={18} aria-hidden />
        </button>
      </header>

      <div className="overlay-body">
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
              <Range
                id="cs-win"
                min={DVR_WINDOW_MINUTES.min}
                max={DVR_WINDOW_MINUTES.max}
                step={DVR_WINDOW_MINUTES.step}
                value={draft.dvr.windowMinutes}
                onChange={(v) => set({ dvr: { ...draft.dvr, windowMinutes: v } })}
              />
              <span className="slider-value">{windowLabel(draft.dvr.windowMinutes)}</span>
            </div>
          )}
        </div>

        <div className="stack-3">
          <span className="section-title">Burned-in info</span>
          <div className="chips">
            {OVERLAY_CHIPS.map(([key, label]) => (
              <ToggleChip
                key={key}
                on={draft.overlay[key]}
                onToggle={() => set({ overlay: { ...draft.overlay, [key]: !draft.overlay[key] } })}
              >
                {label}
              </ToggleChip>
            ))}
          </div>
        </div>

        <div className="advanced">
          <button className="btn ghost advanced-toggle" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
            <ChevronRight size={18} className={advanced ? 'chev chev-open' : 'chev'} aria-hidden />
            Advanced
            <span className="advanced-summary">{advancedSummary(draft)}</span>
          </button>
          {advanced && (
            <div className="stack-3 reveal" style={{ gap: 'var(--space-5)' }}>
              <div className="stack-2">
                <span className="field-label-plain">Segment duration</span>
                <Segmented
                  label="Segment duration"
                  wide
                  options={SEGMENT_DURATIONS.map((v) => ({ value: v, label: `${v} s` }))}
                  value={draft.segmentDuration}
                  onChange={(v) => set({ segmentDuration: v })}
                />
              </div>
              <div className="stack-2">
                <span className="field-label-plain">Frame rate</span>
                <Segmented
                  label="Frame rate"
                  wide
                  options={FRAME_RATES.map((v) => ({ value: v, label: `${v} fps` }))}
                  value={draft.frameRate}
                  onChange={(v) => set({ frameRate: v })}
                />
              </div>
              <div className="stack-2">
                <span className="field-label-plain">Renditions</span>
                <div className="chips">
                  {RENDITION_LADDER.map((r) => {
                    const on = draft.renditions.includes(r.id);
                    return (
                      <ToggleChip
                        key={r.id}
                        on={on}
                        // At least one rendition: the last one can't be turned off.
                        disabled={on && draft.renditions.length === 1}
                        detail={`${(r.bitrate / 1e6).toFixed(1)} Mbps`}
                        onToggle={() => toggleRendition(r.id)}
                      >
                        {r.id}
                      </ToggleChip>
                    );
                  })}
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
        {!isNew && (
          <button className="btn ghost btn-lg danger-text" onClick={() => void remove()}>
            {confirmDelete ? 'Click again to delete' : 'Delete'}
          </button>
        )}
        <button className="btn ghost btn-lg foot-push" onClick={onClose}>
          Cancel
        </button>
        <button
          className="btn primary btn-lg btn-strong"
          disabled={!name || !changed || busy}
          onClick={() => void save()}
        >
          {needsRestart ? 'Save and restart' : 'Save'}
        </button>
      </footer>
    </Overlay>
  );
}
