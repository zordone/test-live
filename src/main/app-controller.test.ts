import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FFMPEG, VENDOR_DIR } from '../engine/test-support.ts';
import { defaultPreset, type ChannelPreset } from '../shared/channel-preset.ts';
import { AppController, parseFfmpegVersion, type AppControllerOptions } from './app-controller.ts';
import type { StoredState } from './store.ts';

// Real engine and server (FFmpeg from vendor/), HTTP only, any free port, one small rendition to keep renders short.
const small = (id: string, name: string): ChannelPreset => ({ ...defaultPreset(id, name), renditions: ['360p'] });

const baseOptions = (over: Partial<AppControllerOptions> = {}): AppControllerOptions => ({
  vendorDir: VENDOR_DIR,
  tlsDir: path.join(os.tmpdir(), 'test-live-unused-tls'),
  appVersion: '0.1.0',
  presets: [small('default', 'Default')],
  settings: { keepAwake: 'players', https: false, ports: { http: 0, https: 0 } },
  https: false,
  server: { network: () => ({ hostname: 'test.local', addresses: ['192.0.2.1'] }), watchMs: 0 },
  log: () => {},
  ...over,
});

let c: AppController;
let changes = 0;
const saved: StoredState[] = [];
const blocker: string[] = [];
beforeAll(async () => {
  c = new AppController(
    baseOptions({
      onChange: () => changes++,
      onStateChange: (s) => saved.push(s),
      keepAwake: { blocker: { start: () => blocker.push('start'), stop: () => blocker.push('stop') } },
    }),
  );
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
    expect(s.server).toMatchObject({ ready: true, problem: null, hostname: 'test.local', addresses: ['192.0.2.1'] });
    expect(s.server.ports.https).toBeNull();
    expect(s.versions).toEqual({ app: '0.1.0', ffmpeg: '9.1' });
    expect(s.channels.map((x) => [x.preset.id, x.run])).toEqual([['default', 'off']]);
    expect(ch('default').live).toBeNull();
  });

  it('runs the live controls through the state machine', async () => {
    expect(blocker).toEqual([]);
    expect(await c.startChannel('default')).toEqual({ ok: true });
    // "While players are watching": a start keeps the Mac awake while players have time to connect.
    expect(blocker).toEqual(['start']);
    expect(c.snapshot().keepingAwake).toBe(true);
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
    // Live controls change nothing that is stored.
    expect(saved).toEqual([]);
  }, 30_000);

  it('adds a channel and starts it', async () => {
    const before = changes;
    const p = { ...small('dvrtest', 'DVR test'), dvr: { enabled: true, windowMinutes: 30 } };
    expect(await c.saveChannel(p, 'start')).toEqual({ ok: true });
    expect(changes).toBeGreaterThan(before);
    expect(saved.at(-1)!.presets.map((x) => x.name)).toEqual(['Default', 'DVR test']);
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
    expect(saved.at(-1)!.presets.map((x) => x.id)).toEqual(['default']);
    expect(c.deleteChannel('dvrtest')).toMatchObject({ ok: false });
    expect(c.snapshot().channels).toHaveLength(1);
    expect(c.runningNames()).toEqual(['Default']);
  });

  it('changes settings, moving the listeners to new ports', async () => {
    expect(await c.setSettings({ keepAwake: 'off' })).toEqual({ ok: true });
    expect(c.snapshot().settings.keepAwake).toBe('off');
    expect(saved.at(-1)!.settings.keepAwake).toBe('off');
    expect(blocker.at(-1)).toBe('stop');
    expect(c.snapshot().keepingAwake).toBe(false);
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

describe('AppController problems', () => {
  let dir: string;
  beforeAll(() => (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-problems-'))));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  /** A vendor dir whose `ffmpeg` is this shell script. */
  const vendorWith = (name: string, script: string) => {
    const v = path.join(dir, name);
    fs.mkdirSync(v);
    fs.writeFileSync(path.join(v, 'ffmpeg'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    return v;
  };
  const withoutFfmpegPath = async (fn: () => Promise<void>) => {
    const saved = process.env.FFMPEG_PATH;
    delete process.env.FFMPEG_PATH;
    try {
      await fn();
    } finally {
      if (saved !== undefined) process.env.FFMPEG_PATH = saved;
    }
  };

  it('says when FFmpeg is missing, and how to get it', () =>
    withoutFfmpegPath(async () => {
      const empty = path.join(dir, 'empty');
      fs.mkdirSync(empty);
      const x = new AppController(baseOptions({ vendorDir: empty }));
      await x.init();
      const s = x.snapshot();
      expect(s.server.ready).toBe(false);
      expect(s.server.problem).toEqual({
        kind: 'ffmpeg',
        title: 'FFmpeg is missing',
        detail: `Test Live makes its streams with FFmpeg, and there is none at ${path.join(empty, 'ffmpeg')}.`,
        hint: 'Run `yarn fetch-binaries` in the repo, then try again.',
      });
      expect(await x.startChannel('default')).toEqual({ ok: false, error: 'FFmpeg is missing' });
      const packaged = new AppController(baseOptions({ vendorDir: empty, packaged: true }));
      await packaged.init();
      expect(packaged.snapshot().server.problem!.hint).toBe('Reinstall Test Live from its .dmg, then try again.');
    }));

  it(
    "says when FFmpeg doesn't work, with its last error line; Try again recovers once it works",
    () =>
      withoutFfmpegPath(async () => {
        const v = vendorWith(
          'broken',
          `if [ -f "${dir}/fixed" ]; then exec "${FFMPEG}" "$@"; fi\necho "noise" >&2\necho "Killed: 9" >&2\nexit 137`,
        );
        const x = new AppController(baseOptions({ vendorDir: v }));
        await x.init();
        expect(x.snapshot().server.problem).toMatchObject({
          kind: 'ffmpeg',
          title: "FFmpeg doesn't work",
          detail: `FFmpeg (${path.join(v, 'ffmpeg')}) failed: Killed: 9`,
        });
        fs.writeFileSync(path.join(dir, 'fixed'), '');
        expect(await x.retry()).toEqual({ ok: true });
        expect(x.snapshot().server).toMatchObject({ ready: true, problem: null });
        await x.close();
      }),
    30_000,
  );

  it(
    'shows segments that fail to render on their channel',
    () =>
      withoutFfmpegPath(async () => {
        // Works until the marker file exists, then every FFmpeg run fails.
        const marker = path.join(dir, 'fail-now');
        const v = vendorWith(
          'flaky',
          `if [ -f "${marker}" ]; then echo "Out of memory" >&2; exit 1; fi\nexec "${FFMPEG}" "$@"`,
        );
        const x = new AppController(baseOptions({ vendorDir: v }));
        await x.init();
        expect(await x.startChannel('default')).toEqual({ ok: true });
        const port = x.snapshot().server.ports.http;
        expect(x.snapshot().channels[0]!.live!.renderError).toBeNull();
        fs.writeFileSync(marker, '');
        // The oldest segment in the window: not rendered yet, so FFmpeg runs.
        const state = (await (await fetch(`http://127.0.0.1:${port}/api/ch/default/state`)).json()) as {
          windowStart: number;
        };
        const res = await fetch(`http://127.0.0.1:${port}/ch/default/360p/${state.windowStart}.m4s`);
        expect(res.status).toBe(500);
        expect(x.snapshot().channels[0]!.live!.renderError).toBe(
          'Segments fail to render, so players get errors. FFmpeg: Out of memory',
        );
        await x.close();
      }),
    30_000,
  );

  it('says when no port is free, and recovers on Try again', async () => {
    const blocker = net.createServer();
    const port = await new Promise<number>((resolve) =>
      blocker.listen({ port: 0, host: '::', ipv6Only: false }, () =>
        resolve((blocker.address() as net.AddressInfo).port),
      ),
    );
    const x = new AppController(
      baseOptions({
        settings: { keepAwake: 'off', https: false, ports: { http: port, https: port + 1 } },
        server: { network: () => ({ hostname: 'test.local', addresses: [] }), watchMs: 0, portTries: 1 },
      }),
    );
    await x.init();
    expect(x.snapshot().server.problem).toEqual({
      kind: 'ports',
      title: 'No free port',
      detail: `Ports ${port} to ${port} are all taken, so the streams can't be served.`,
      hint: 'Pick other ports in App settings, or quit the app that uses them.',
    });
    await new Promise((r) => blocker.close(r));
    expect(await x.retry()).toEqual({ ok: true });
    expect(x.snapshot().server.ports.http).toBe(port);
    await x.close();
  }, 30_000);
});

describe('parseFfmpegVersion', () => {
  it('reads the version from `ffmpeg -version`', () => {
    expect(parseFfmpegVersion('ffmpeg version 9.1-https://www.martin-riedl.de Copyright (c) 2000-2026')).toBe('9.1');
    expect(parseFfmpegVersion('ffmpeg version 7.0.2 Copyright')).toBe('7.0.2');
    expect(parseFfmpegVersion('nope')).toBeNull();
  });
});
