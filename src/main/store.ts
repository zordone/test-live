// The channels and the app settings, kept in <userData>/settings.json between launches (PLAN M4). Electron-free and
// tested. The file is untrusted input: every channel goes through validatePreset and every setting through
// applySettingsPatch, and whatever doesn't pass is skipped (logged), never used. Which channels were running is never
// stored: nothing starts by itself (PLAN §2, Launch).
import fs from 'node:fs';
import path from 'node:path';
import { applySettingsPatch, defaultSettings } from '../shared/app-settings.ts';
import { defaultPreset, validatePreset, type ChannelPreset } from '../shared/channel-preset.ts';
import type { AppSettings } from '../shared/ipc.ts';

export const STORE_FILE = 'settings.json';
/** A file that can't be read as JSON is kept under this name, so a damaged file doesn't silently lose the channels. */
export const DAMAGED_SUFFIX = '.damaged';
const VERSION = 1;

export interface StoredState {
  presets: ChannelPreset[];
  settings: AppSettings;
}

export interface LoadResult extends StoredState {
  /** No file yet: the first run, which gets the "Default" channel. */
  firstRun: boolean;
  /** What was skipped and why (for the log). */
  problems: string[];
}

/** The first run's state: the "Default" channel and the default settings. */
export function initialState(): StoredState {
  return { presets: [defaultPreset('default', 'Default')], settings: defaultSettings() };
}

/** Reads the stored state. A missing file is the first run; a damaged one is set aside and the defaults are used. */
export function loadState(dir: string): LoadResult {
  const file = path.join(dir, STORE_FILE);
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    const first = (e as NodeJS.ErrnoException).code === 'ENOENT';
    return { ...initialState(), firstRun: first, problems: first ? [] : [`${STORE_FILE}: ${(e as Error).message}`] };
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    const kept = setAside(file);
    return {
      ...initialState(),
      firstRun: false,
      problems: [`${STORE_FILE} is not valid JSON (${(e as Error).message}); ${kept}, starting with the defaults`],
    };
  }
  return { ...parseState(data), firstRun: false };
}

function setAside(file: string): string {
  try {
    fs.renameSync(file, file + DAMAGED_SUFFIX);
    return `kept as ${path.basename(file)}${DAMAGED_SUFFIX}`;
  } catch {
    return 'could not keep a copy';
  }
}

/** The usable parts of a stored state: valid channels (no duplicate ids) and valid settings, each on its own. */
export function parseState(data: unknown): StoredState & { problems: string[] } {
  const problems: string[] = [];
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    problems.push(`${STORE_FILE}: not an object; starting with the defaults`);
    return { ...initialState(), problems };
  }
  const d = data as Record<string, unknown>;

  const presets: ChannelPreset[] = [];
  if (!Array.isArray(d.channels)) {
    // Without a channel list there is nothing to keep: start as on the first run.
    problems.push('channels: missing or not a list; starting with "Default"');
    presets.push(...initialState().presets);
  } else {
    d.channels.forEach((c: unknown, i) => {
      const v = validatePreset(c);
      if (!v.ok) problems.push(`channel ${i + 1} skipped: ${v.errors.join('; ')}`);
      else if (presets.some((p) => p.id === v.preset.id)) problems.push(`channel ${i + 1} skipped: duplicate id`);
      else presets.push(v.preset);
    });
  }

  // Each setting on its own, so one bad value doesn't reset the others.
  let settings = defaultSettings();
  const s = d.settings;
  if (typeof s === 'object' && s !== null && !Array.isArray(s)) {
    for (const [key, value] of Object.entries(s as Record<string, unknown>)) {
      if (!['keepAwake', 'https', 'ports'].includes(key)) continue;
      const r = applySettingsPatch(settings, { [key]: value });
      if (r.ok) settings = r.settings;
      else problems.push(`setting skipped: ${r.error}`);
    }
  } else if (s !== undefined) problems.push('settings: not an object; using the defaults');

  return { presets, settings, problems };
}

/** Writes the state atomically (a temporary file, then rename), so a crash never leaves half a file. */
export function saveState(dir: string, state: StoredState): void {
  const file = path.join(dir, STORE_FILE);
  fs.mkdirSync(dir, { recursive: true });
  const body = { version: VERSION, channels: state.presets, settings: state.settings };
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(body, null, 2) + '\n');
  fs.renameSync(`${file}.tmp`, file);
}
