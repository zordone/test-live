import { AlertTriangle, RotateCw, Settings } from 'lucide-react';
import { useState } from 'react';
import type { AppProblem } from '../../shared/ipc.ts';

interface ProblemBannerProps {
  problem: AppProblem;
  /** Opens App settings (for port problems: pick other ports there). */
  onAppSettings: () => void;
}

/**
 * Why no stream can run: FFmpeg is missing or broken, or the listeners couldn't start (no free port). Shown at the top
 * of the detail pane, whichever channel is selected, with what to do and "Try again".
 */
export function ProblemBanner({ problem, onAppSettings }: ProblemBannerProps) {
  const [busy, setBusy] = useState(false);
  const retry = () => {
    setBusy(true);
    void window.testLive.retry().finally(() => setBusy(false));
  };
  return (
    <div className="problem" role="alert" data-testid="problem">
      <AlertTriangle size={20} className="problem-icon" aria-hidden />
      <div className="problem-text">
        <strong>{problem.title}</strong>
        <span>{problem.detail}</span>
        {/* `command` in a hint is shown as code. */}
        <span className="problem-hint">
          {problem.hint.split('`').map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part))}
        </span>
      </div>
      <div className="problem-actions">
        {problem.kind === 'ports' && (
          <button className="btn secondary btn-md" onClick={onAppSettings}>
            <Settings size={14} aria-hidden />
            App settings
          </button>
        )}
        <button className="btn secondary btn-md" onClick={retry} disabled={busy}>
          <RotateCw size={14} aria-hidden />
          {busy ? 'Trying…' : 'Try again'}
        </button>
      </div>
    </div>
  );
}
