import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { defaultPreset } from '../shared/channel-preset.ts';
import type { AppSnapshot, ChannelView, LiveView } from '../shared/ipc.ts';
import { App, ControlRoom } from './App.tsx';
import { AppSettingsDialog } from './components/AppSettingsDialog.tsx';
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
  renderError: null,
  ...over,
});
const channel = (over: Partial<ChannelView> = {}): ChannelView => {
  const preset = defaultPreset('default', 'Default');
  return { preset, runningPreset: null, run: 'off', live: null, log: [], error: null, ...over };
};
const snapshot = (channels: ChannelView[], https = false): AppSnapshot => ({
  now: NOW,
  channels,
  server: {
    ready: true,
    problem: null,
    ports: { http: 7357, https: 7358 },
    hostname: 'mbp.local',
    addresses: ['192.168.1.5'],
    httpsError: null,
    certError: null,
  },
  settings: { keepAwake: 'players', https, ports: { http: 7357, https: 7358 } },
  ca: { name: 'mkcert me@mbp.local', trustedOnMac: false, busy: false },
  keepingAwake: false,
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
    expect(html).toContain('HTTPS off');
    expect(enabled(html, 'Program change')).toBe(false);
  });

  it('offers the URLs over HTTPS when the app setting says so', () => {
    const html = renderToString(<ControlRoom snapshot={snapshot([channel()], true)} />);
    expect(html).toContain('https://localhost:7358/ch/default/master.m3u8');
    expect(html).toContain('HTTPS on');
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
});

describe('Problems', () => {
  const problem = {
    kind: 'ffmpeg' as const,
    title: 'FFmpeg is missing',
    detail: 'Test Live makes its streams with FFmpeg, and there is none at /x/ffmpeg.',
    hint: 'Reinstall Test Live from its .dmg, then try again.',
  };
  const down = (channels: ChannelView[]): AppSnapshot => {
    const s = snapshot(channels);
    return { ...s, server: { ...s.server, ready: false, problem, ports: { http: 7357, https: null } } };
  };

  it('shows what failed and what to do, with Try again, whichever channel is selected', () => {
    for (const channels of [[channel()], []]) {
      const html = renderToString(<ControlRoom snapshot={down(channels)} />);
      expect(html).toContain('FFmpeg is missing');
      expect(html).toContain('there is none at /x/ffmpeg.');
      expect(html).toContain('Reinstall Test Live from its .dmg');
      expect(enabled(html, 'Try again')).toBe(true);
      expect(html).not.toContain('App settings</button>');
    }
    expect(enabled(renderToString(<ControlRoom snapshot={down([channel()])} />), 'Start')).toBe(false);
  });

  it('offers App settings for a port problem', () => {
    const s = down([channel()]);
    s.server.problem = { ...problem, kind: 'ports', title: 'No free port' };
    expect(renderToString(<ControlRoom snapshot={s} />)).toContain('App settings</button>');
  });

  it("says on the URL card when a port was taken or HTTPS isn't working", () => {
    const s = snapshot([channel()], true);
    s.server = { ...s.server, ports: { http: 7359, https: null }, httpsError: 'mkcert is missing: /x/mkcert' };
    const html = renderToString(<ControlRoom snapshot={s} />);
    expect(html).toContain('HTTPS isn&#x27;t working, so these URLs use plain HTTP.');
    expect(html).toContain('Port 7357 is taken, so these URLs use 7359.');
    expect(html).toContain('http://localhost:7359/ch/default/master.m3u8');
    const settings = renderToString(<AppSettingsDialog snapshot={s} onDeviceSetup={() => {}} onClose={() => {}} />);
    expect(settings).toContain('HTTPS isn&#x27;t working: mkcert is missing: /x/mkcert');
    expect(enabled(settings, 'Try again')).toBe(true);
  });

  it('shows segments that fail to render on their channel', () => {
    const p = defaultPreset('default', 'Default');
    const renderError = 'Segments fail to render, so players get errors. FFmpeg: Out of memory';
    const html = render([channel({ run: 'on', runningPreset: p, live: live({ renderError }) })]);
    expect(html).toContain(renderError);
  });

  it('shows whether the Mac is kept awake', () => {
    const s = { ...snapshot([channel()]), keepingAwake: true };
    const props = { onDeviceSetup: () => {}, onClose: () => {} };
    expect(renderToString(<AppSettingsDialog snapshot={s} {...props} />)).toContain('Keeping your Mac awake now.');
    s.keepingAwake = false;
    expect(renderToString(<AppSettingsDialog snapshot={s} {...props} />)).toContain('Your Mac can sleep now.');
  });
});

describe('Channel settings', () => {
  const props = { onClose: () => {}, onSaved: () => {} };
  it('saves a new channel', () => {
    const html = renderToString(<ChannelSheet initial={defaultPreset('x', '')} isNew running={false} {...props} />);
    expect(html).toContain('New channel');
    expect(enabled(html, 'Save')).toBe(false); // no name yet
    expect(html).not.toContain('Delete');
    expect(html).not.toContain('Always included');
  });
  it('saves an off-air channel, with nothing to save until something changes', () => {
    const html = renderToString(
      <ChannelSheet initial={defaultPreset('x', 'X')} isNew={false} running={false} {...props} />,
    );
    expect(html).toContain('Channel settings');
    expect(enabled(html, 'Save')).toBe(false);
    expect(html).toContain('Delete');
  });
  it('shows the burned-in info and renditions as the same toggle chips', () => {
    const html = renderToString(
      <ChannelSheet initial={defaultPreset('x', 'X')} isNew={false} running={false} {...props} />,
    );
    expect(html.match(/class="chip"/g)).toHaveLength(4); // Advanced (renditions) is collapsed
  });
});
