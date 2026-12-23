// App settings (PLAN §2): defaults and validation of untrusted input (an IPC message; from M4 the stored file).
import { DEFAULT_PORTS } from './app-info.ts';
import type { AppSettings, KeepAwakeMode } from './ipc.ts';

export const KEEP_AWAKE_MODES: readonly KeepAwakeMode[] = ['off', 'live', 'players'];

export function defaultSettings(): AppSettings {
  return { keepAwake: 'players', https: false, ports: { http: DEFAULT_PORTS.http, https: DEFAULT_PORTS.https } };
}

/** Ports a user may pick: unprivileged, so no admin rights are needed. */
export const PORT_RANGE = { min: 1024, max: 65535 } as const;

export function isValidPort(p: unknown): p is number {
  return typeof p === 'number' && Number.isInteger(p) && p >= PORT_RANGE.min && p <= PORT_RANGE.max;
}

export type SettingsPatchResult = { ok: true; settings: AppSettings } | { ok: false; error: string };

/** Applies a partial update to `current`, or says what is wrong with it. */
export function applySettingsPatch(current: AppSettings, patch: unknown): SettingsPatchResult {
  if (typeof patch !== 'object' || patch === null) return { ok: false, error: 'settings must be an object' };
  const p = patch as Record<string, unknown>;
  const next: AppSettings = { keepAwake: current.keepAwake, https: current.https, ports: { ...current.ports } };
  if ('keepAwake' in p) {
    if (!KEEP_AWAKE_MODES.includes(p.keepAwake as KeepAwakeMode))
      return { ok: false, error: `keepAwake: one of ${KEEP_AWAKE_MODES.join(', ')}` };
    next.keepAwake = p.keepAwake as KeepAwakeMode;
  }
  if ('https' in p) {
    if (typeof p.https !== 'boolean') return { ok: false, error: 'https: true or false' };
    next.https = p.https;
  }
  if ('ports' in p) {
    const ports = p.ports as Record<string, unknown> | null;
    if (typeof ports !== 'object' || ports === null || !isValidPort(ports.http) || !isValidPort(ports.https))
      return { ok: false, error: `ports: whole numbers from ${PORT_RANGE.min} to ${PORT_RANGE.max}` };
    if (ports.http === ports.https) return { ok: false, error: 'ports: HTTP and HTTPS need different ports' };
    next.ports = { http: ports.http, https: ports.https };
  }
  return { ok: true, settings: next };
}
