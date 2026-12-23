import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { defaultPreset } from '../shared/channel-preset.ts';
import type { AppSnapshot, ChannelView, LiveView } from '../shared/ipc.ts';
import { App, ControlRoom } from './App.tsx';
import { ChannelSheet } from './components/ChannelSheet.tsx';

const NOW = Date.UTC(2026, 11, 23, 12, 0, 0);
const live = (over: Partial<LiveView> = {}): LiveView => ({
  status: 'live',
  onAir: 'live',
  allowedActions: ['programChange', 'outageStart', 'end'],
  startedAt: NOW - 3_151_000,
  liveSince: NOW - 3_151_000,
  outageSince: null,
  players: 2,
  ...over,
});
const channel = (over: Partial<ChannelView> = {}): ChannelView => {
  const preset = defaultPreset('default', 'Default');
  return { preset, runningPreset: null, run: 'off', live: null, log: [], error: null, ...over };
};
const snapshot = (channels: ChannelView[]): AppSnapshot => ({
  now: NOW,
  channels,
  server: {
    ready: true,
    error: null,
    ports: { http: 7357, https: 7358 },
    hostname: 'mbp.local',
    addresses: ['192.168.1.5'],
    httpsError: null,
  },
  settings: { keepAwake: 'players', ports: { http: 7357, https: 7358 } },
  ca: { name: 'mkcert me@mbp.local', trustedOnMac: false, busy: false },
  versions: { app: '0.1.0', ffmpeg: '9.1' },
});
const render = (channels: ChannelView[]) => renderToString(<ControlRoom snapshot={snapshot(channels)} />);
/** Whether the button with this label is enabled. */
const enabled = (html: string, label: string) => {
  const button = html.split('<button').find((b) => b.includes(`${label}</button>`));
  if (!button) throw new Error(`no button "${label}"`);
  return !button.slice(0, button.indexOf('>')).includes('disabled=""');
};

describe('Control room', () => {
  it('shows a loading state before the first snapshot', () => {
    expect(renderToString(<App />)).toContain('Starting Test Live…');
  });

  it('shows an off-air channel with Start and its URLs', () => {
    const html = render([channel()]);
    expect(html).toContain('Off air');
    expect(html).toContain('Stopped · URLs return 404 until you start it');
    expect(html).toContain('Start stream');
    expect(html).toContain('http://localhost:7357/ch/default/master.m3u8');
    expect(html).toContain('DVR off · 6 s · 4 renditions');
    expect(html).toContain('Network on · mbp.local');
    expect(enabled(html, 'Program change')).toBe(false);
  });

  it('enables the live controls per the state machine', () => {
    const p = defaultPreset('default', 'Default');
    let html = render([channel({ run: 'on', runningPreset: p, live: live() })]);
    expect(html).toContain('Live');
    expect(html).toContain('Up 00:52:31 · 2 players connected');
    expect(enabled(html, 'Program change')).toBe(true);
    expect(enabled(html, 'Start outage')).toBe(true);
    expect(enabled(html, 'End stream')).toBe(true);

    html = render([
      channel({
        run: 'on',
        runningPreset: p,
        live: live({
          status: 'outage',
          onAir: 'outage',
          allowedActions: ['outageEnd', 'end'],
          outageSince: NOW - 34_000,
        }),
      }),
    ]);
    expect(html).toContain('Encoder outage');
    expect(html).toContain('No new segments · <!-- -->00:34');
    expect(enabled(html, 'Program change')).toBe(false);
    expect(enabled(html, 'End outage')).toBe(true);

    html = render([
      channel({ run: 'on', runningPreset: p, live: live({ status: 'ended', allowedActions: ['goLive'] }) }),
    ]);
    expect(html).toContain('Stream ended');
    expect(html).toContain('Go live again');
    expect(html).not.toContain('Start outage');
  });

  it('says when saved settings wait for a restart', () => {
    const running = defaultPreset('default', 'Default');
    const saved = { ...running, segmentDuration: 2 as const };
    const html = render([channel({ preset: saved, runningPreset: running, run: 'on', live: live() })]);
    expect(html).toContain('Saved settings apply after a restart.');
    expect(html).toContain('<dd>6<!-- --> s</dd>'); // the card shows what is streaming
  });
});

describe('Channel settings', () => {
  const props = { onClose: () => {}, onSaved: () => {} };
  it('offers "Save and start" for a new channel', () => {
    const html = renderToString(<ChannelSheet initial={defaultPreset('x', '')} isNew running={false} {...props} />);
    expect(html).toContain('New channel');
    expect(html).toContain('Save and start');
    expect(html).not.toContain('Delete');
  });
  it('locks a live channel: "Restart to apply"', () => {
    const html = renderToString(<ChannelSheet initial={defaultPreset('x', 'X')} isNew={false} running {...props} />);
    expect(html).toContain('Channel settings');
    expect(html).toContain('Restart to apply');
    expect(html).toContain('stream settings are locked');
  });
});
