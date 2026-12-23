import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VENDOR_DIR } from '../engine/test-support.ts';
import { defaultPreset, type ChannelPreset } from '../shared/channel-preset.ts';
import { AppController, parseFfmpegVersion } from './app-controller.ts';

// Real engine and server (FFmpeg from vendor/), HTTP only, any free port, one small rendition to keep renders short.
const small = (id: string, name: string): ChannelPreset => ({ ...defaultPreset(id, name), renditions: ['360p'] });

let c: AppController;
let changes = 0;
beforeAll(async () => {
  c = new AppController({
    vendorDir: VENDOR_DIR,
    tlsDir: path.join(os.tmpdir(), 'test-live-unused-tls'),
    appVersion: '0.1.0',
    presets: [small('default', 'Default')],
    settings: { keepAwake: 'players', https: false, ports: { http: 0, https: 0 } },
    https: false,
    server: { network: () => ({ hostname: 'test.local', addresses: ['192.0.2.1'] }), watchMs: 0 },
    onChange: () => changes++,
    log: () => {},
  });
  await c.init();
}, 30_000);
afterAll(() => c.close());

const ch = (id: string) => c.snapshot().channels.find((x) => x.preset.id === id)!;

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

describe('AppController', () => {
  it('starts with the engine and server up and every channel off', () => {
    const s = c.snapshot();
    expect(s.server).toMatchObject({ ready: true, error: null, hostname: 'test.local', addresses: ['192.0.2.1'] });
    expect(s.server.ports.https).toBeNull();
    expect(s.versions).toEqual({ app: '0.1.0', ffmpeg: '9.1' });
    expect(s.channels.map((x) => [x.preset.id, x.run])).toEqual([['default', 'off']]);
    expect(ch('default').live).toBeNull();
  });

  it('runs the live controls through the state machine', async () => {
    expect(await c.startChannel('default')).toEqual({ ok: true });
    let v = ch('default');
    expect(v.run).toBe('on');
    expect(v.live).toMatchObject({ status: 'live', onAir: 'live', players: 0, outageSince: null });
    expect(v.live!.allowedActions).toEqual(['programChange', 'outageStart', 'end']);
    expect(v.log[0]!.text).toBe('Channel started');

    expect(c.liveAction('default', 'goLive')).toEqual({
      ok: false,
      error: 'Go live again is not possible: the stream is live',
    });
    expect(c.liveAction('default', 'nonsense')).toMatchObject({ ok: false });
    expect(c.liveAction('default', 'programChange')).toEqual({ ok: true });
    expect(ch('default').log[0]!.text).toMatch(/^Program change → Program \d+$/);

    expect(c.liveAction('default', 'outageStart')).toEqual({ ok: true });
    expect(ch('default').live!.status).toBe('outage');
    expect(c.liveAction('default', 'end')).toEqual({ ok: true }); // closes the outage
    v = ch('default');
    expect(v.live!.status).toBe('ended');
    expect(v.live!.allowedActions).toEqual(['goLive']);
    expect(v.log.map((l) => l.text)).toEqual(['Stream ended', 'Outage ended · no gap', 'Outage started']);
    expect(c.liveAction('default', 'goLive')).toEqual({ ok: true });
    expect(ch('default').log[0]!.text).toMatch(/^Went live again → Program \d+$/);
  }, 30_000);

  it('adds a channel and starts it', async () => {
    const before = changes;
    const p = { ...small('dvrtest', 'DVR test'), dvr: { enabled: true, windowMinutes: 30 } };
    expect(await c.saveChannel(p, 'start')).toEqual({ ok: true });
    expect(changes).toBeGreaterThan(before);
    expect(c.snapshot().channels.map((x) => x.preset.name)).toEqual(['Default', 'DVR test']);
    expect(ch('dvrtest')).toMatchObject({ run: 'on', runningPreset: p });
    expect(await c.saveChannel({ ...p, id: 'Bad Id' }, 'save')).toMatchObject({ ok: false });
  }, 30_000);

  it('keeps a running channel on its settings until "Restart to apply"', async () => {
    const changed: ChannelPreset = { ...ch('dvrtest').preset, name: 'DVR 10', segmentDuration: 10 };
    expect(await c.saveChannel(changed, 'save')).toEqual({ ok: true });
    let v = ch('dvrtest');
    expect(v.preset.segmentDuration).toBe(10);
    expect(v.runningPreset!.segmentDuration).toBe(6);
    expect(await c.saveChannel(changed, 'restart')).toEqual({ ok: true });
    v = ch('dvrtest');
    expect(v.runningPreset).toEqual(changed);
    expect(v.log.map((l) => l.text).slice(0, 2)).toEqual(['Channel started', 'Channel stopped']);
  }, 30_000);

  it('stops and deletes channels', () => {
    expect(c.stopChannel('dvrtest')).toEqual({ ok: true });
    expect(ch('dvrtest')).toMatchObject({ run: 'off', live: null, runningPreset: null });
    expect(ch('dvrtest').log[0]!.text).toBe('Channel stopped');
    expect(c.liveAction('dvrtest', 'programChange')).toEqual({ ok: false, error: 'The channel is not running.' });
    expect(c.deleteChannel('dvrtest')).toEqual({ ok: true });
    expect(c.deleteChannel('dvrtest')).toMatchObject({ ok: false });
    expect(c.snapshot().channels).toHaveLength(1);
    expect(c.anyRunning()).toBe(true);
  });

  it('changes settings, moving the listeners to new ports', async () => {
    expect(await c.setSettings({ keepAwake: 'off' })).toEqual({ ok: true });
    expect(c.snapshot().settings.keepAwake).toBe('off');
    expect(await c.setSettings({ keepAwake: 'never' })).toMatchObject({ ok: false });
    const port = await freePort();
    expect(await c.setSettings({ ports: { http: port, https: port + 1 } })).toEqual({ ok: true });
    expect(c.snapshot().server.ports.http).toBe(port);
    const r = await fetch(`http://127.0.0.1:${port}/channels.json`);
    expect(await r.json()).toEqual([{ id: 'default', name: 'Default', status: 'live' }]);
  });

  it('reports that there is no certificate without HTTPS', async () => {
    expect(c.snapshot().ca).toEqual({ name: null, trustedOnMac: null, busy: false });
    expect(await c.trustCa()).toMatchObject({ ok: false });
  });
});

describe('parseFfmpegVersion', () => {
  it('reads the version from `ffmpeg -version`', () => {
    expect(parseFfmpegVersion('ffmpeg version 9.1-https://www.martin-riedl.de Copyright (c) 2000-2026')).toBe('9.1');
    expect(parseFfmpegVersion('ffmpeg version 7.0.2 Copyright')).toBe('7.0.2');
    expect(parseFfmpegVersion('nope')).toBeNull();
  });
});
