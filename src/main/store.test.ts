import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultSettings } from '../shared/app-settings.ts';
import { defaultPreset } from '../shared/channel-preset.ts';
import { DAMAGED_SUFFIX, loadState, parseState, saveState, STORE_FILE } from './store.ts';

let dir: string;
beforeEach(() => (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-store-'))));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const file = () => path.join(dir, STORE_FILE);

describe('loadState', () => {
  it('gives the first run the "Default" channel and the default settings', () => {
    expect(loadState(dir)).toEqual({
      presets: [defaultPreset('default', 'Default')],
      settings: defaultSettings(),
      firstRun: true,
      problems: [],
    });
  });

  it('round-trips channels and settings', () => {
    const presets = [
      defaultPreset('default', 'Default'),
      { ...defaultPreset('dvr1', 'DVR test'), dvr: { enabled: true, windowMinutes: 45 }, segmentDuration: 2 as const },
    ];
    const settings = { keepAwake: 'live' as const, https: true, ports: { http: 8000, https: 8001 } };
    saveState(dir, { presets, settings });
    expect(loadState(dir)).toEqual({ presets, settings, firstRun: false, problems: [] });
    expect(fs.existsSync(`${file()}.tmp`)).toBe(false);
  });

  it('keeps an empty channel list (every channel deleted) instead of bringing "Default" back', () => {
    saveState(dir, { presets: [], settings: defaultSettings() });
    expect(loadState(dir).presets).toEqual([]);
  });

  it('sets a damaged file aside and starts with the defaults', () => {
    fs.writeFileSync(file(), '{"channels": [');
    const r = loadState(dir);
    expect(r.presets.map((p) => p.name)).toEqual(['Default']);
    expect(r.firstRun).toBe(false);
    expect(r.problems[0]).toMatch(/not valid JSON.*kept as settings\.json\.damaged/);
    expect(fs.readFileSync(file() + DAMAGED_SUFFIX, 'utf8')).toBe('{"channels": [');
  });
});

describe('parseState', () => {
  it('skips invalid and duplicate channels, keeps the rest', () => {
    const good = defaultPreset('good', 'Good');
    const r = parseState({
      channels: [good, { ...good, name: 'Again' }, { ...good, id: 'Bad Id' }, 'nope'],
      settings: defaultSettings(),
    });
    expect(r.presets).toEqual([good]);
    expect(r.problems).toEqual([
      'channel 2 skipped: duplicate id',
      'channel 3 skipped: id: lowercase letters, digits and "-", 1–40 characters',
      'channel 4 skipped: preset must be an object',
    ]);
  });

  it('takes each valid setting on its own and ignores unknown keys', () => {
    const r = parseState({
      channels: [],
      settings: { keepAwake: 'never', https: true, ports: { http: 80, https: 443 }, extra: 1 },
    });
    expect(r.settings).toEqual({ ...defaultSettings(), https: true });
    expect(r.problems).toHaveLength(2);
  });

  it('starts as on the first run without a channel list', () => {
    expect(parseState({}).presets.map((p) => p.id)).toEqual(['default']);
    expect(parseState(null).presets.map((p) => p.id)).toEqual(['default']);
    expect(parseState([]).settings).toEqual(defaultSettings());
  });
});
