import { describe, expect, it } from 'vitest';
import {
  CHANNEL_ID_PATTERN,
  defaultPreset,
  newChannelId,
  renditionsOf,
  validatePreset,
  windowSegments,
} from './channel-preset.ts';

describe('channel presets', () => {
  it('defaults to the "Default" channel of the plan', () => {
    expect(defaultPreset('default')).toEqual({
      id: 'default',
      name: 'Default',
      dvr: { enabled: false, windowMinutes: 30 },
      overlay: { clock: true, rendition: true, program: true, segment: false },
      segmentDuration: 6,
      frameRate: 30,
      renditions: ['1080p', '720p', '540p', '360p'],
    });
  });

  it('generates valid, distinct ids', () => {
    const a = newChannelId();
    expect(a).toMatch(CHANNEL_ID_PATTERN);
    expect(a).not.toBe(newChannelId());
    expect(validatePreset(defaultPreset()).ok).toBe(true);
  });

  it('computes the window: 60 s without DVR (at least 6 segments), the DVR window with it', () => {
    const p = defaultPreset('x');
    expect(windowSegments(p)).toBe(10);
    expect(windowSegments({ ...p, segmentDuration: 10 })).toBe(6);
    expect(windowSegments({ ...p, segmentDuration: 2 })).toBe(30);
    expect(windowSegments({ ...p, dvr: { enabled: true, windowMinutes: 30 } })).toBe(300);
    expect(windowSegments({ ...p, dvr: { enabled: true, windowMinutes: 60 }, segmentDuration: 2 })).toBe(1800);
  });

  it('keeps renditions in ladder order', () => {
    const v = validatePreset({ ...defaultPreset('x'), renditions: ['360p', '1080p'] });
    expect(v.ok && v.preset.renditions).toEqual(['1080p', '360p']);
    expect(renditionsOf({ renditions: ['360p', '720p'] }).map((r) => r.height)).toEqual([720, 360]);
  });

  it('trims the name and drops unknown fields', () => {
    const v = validatePreset({ ...defaultPreset('x'), name: '  DVR test ', extra: 1 });
    expect(v.ok && v.preset.name).toBe('DVR test');
    expect(v.ok && 'extra' in v.preset).toBe(false);
  });

  it('reports every problem in bad input', () => {
    const v = validatePreset({
      id: 'Bad Id',
      name: ' ',
      dvr: { enabled: 'yes', windowMinutes: 61 },
      overlay: { clock: true },
      segmentDuration: 5,
      frameRate: 24,
      renditions: [],
    });
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.errors.map((e) => e.split(':')[0])).toEqual([
        'id',
        'name',
        'dvr.enabled',
        'dvr.windowMinutes',
        'overlay',
        'segmentDuration',
        'frameRate',
        'renditions',
      ]);
    }
    expect(validatePreset(null)).toEqual({ ok: false, errors: ['preset must be an object'] });
    expect(validatePreset({ ...defaultPreset('x'), renditions: ['720p', '720p'] }).ok).toBe(false);
    expect(validatePreset({ ...defaultPreset('x'), renditions: ['4k'] }).ok).toBe(false);
    expect(validatePreset({ ...defaultPreset('x'), dvr: { enabled: true, windowMinutes: 7 } }).ok).toBe(false);
  });
});
