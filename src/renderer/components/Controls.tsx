// The app's choice controls, one per kind of choice, so the same concept always looks the same:
//   - one of a few short values → Segmented (This Mac / Network, segment duration, frame rate)
//   - any number of on/off items → ToggleChip (burned-in info, renditions)
//   - a value in a range → Range
// Options that need a description each (Keep awake) are radio cards in AppSettingsDialog.
import { Check } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';

interface SegmentedProps<T extends string | number> {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  /** Stretch to the container's width, the options sharing it equally. */
  wide?: boolean;
}

export function Segmented<T extends string | number>({ label, options, value, onChange, wide }: SegmentedProps<T>) {
  return (
    <div className={wide ? 'seg-group seg-wide' : 'seg-group'} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} className="btn seg" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

interface ToggleChipProps {
  on: boolean;
  onToggle: () => void;
  children: ReactNode;
  /** Secondary text after the label, e.g. a bitrate. */
  detail?: string;
  disabled?: boolean;
}

export function ToggleChip({ on, onToggle, children, detail, disabled }: ToggleChipProps) {
  return (
    <button className="chip" aria-pressed={on} onClick={onToggle} disabled={disabled}>
      <span className="chip-check" aria-hidden>
        {on && <Check size={12} strokeWidth={3} />}
      </span>
      {children}
      {detail && <span className="chip-detail mono">{detail}</span>}
    </button>
  );
}

interface RangeProps {
  id: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (v: number) => void;
}

/** A slider: the part up to the value is filled green, no border. */
export function Range({ id, min, max, step, value, onChange }: RangeProps) {
  const fill = `${((value - min) / (max - min)) * 100}%`;
  return (
    <input
      id={id}
      className="range"
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      style={{ '--fill': fill } as CSSProperties}
      onChange={(e) => onChange(Number(e.target.value))}
    />
  );
}
