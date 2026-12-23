import { describe, expect, it } from 'vitest';
import { applySettingsPatch, defaultSettings, isValidPort } from './app-settings.ts';

describe('app settings', () => {
  it('defaults to "while players are watching", plain HTTP and ports 7357/7358', () => {
    expect(defaultSettings()).toEqual({ keepAwake: 'players', https: false, ports: { http: 7357, https: 7358 } });
  });

  it('applies valid patches', () => {
    const s = defaultSettings();
    expect(applySettingsPatch(s, { keepAwake: 'off' })).toEqual({ ok: true, settings: { ...s, keepAwake: 'off' } });
    expect(applySettingsPatch(s, { https: true })).toEqual({ ok: true, settings: { ...s, https: true } });
    expect(applySettingsPatch(s, { ports: { http: 8000, https: 8443 } })).toEqual({
      ok: true,
      settings: { ...s, ports: { http: 8000, https: 8443 } },
    });
    expect(s).toEqual(defaultSettings()); // not mutated
  });

  it('rejects bad input', () => {
    const s = defaultSettings();
    expect(applySettingsPatch(s, null).ok).toBe(false);
    expect(applySettingsPatch(s, { keepAwake: 'always' }).ok).toBe(false);
    expect(applySettingsPatch(s, { https: 'yes' }).ok).toBe(false);
    expect(applySettingsPatch(s, { ports: { http: 80, https: 8443 } }).ok).toBe(false);
    expect(applySettingsPatch(s, { ports: { http: 8000, https: 8000 } }).ok).toBe(false);
    expect(applySettingsPatch(s, { ports: { http: 8000 } }).ok).toBe(false);
    expect(isValidPort(65535)).toBe(true);
    expect(isValidPort(65536)).toBe(false);
    expect(isValidPort(7357.5)).toBe(false);
  });
});
