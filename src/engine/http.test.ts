import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PREVIEW_HEADER } from './constants.ts';
import { Engine } from './engine.ts';
import { clientIp, createHandler } from './http.ts';
import { inspectMedia } from './mp4.ts';
import { FFMPEG } from './test-support.ts';
import { defaultPreset } from '../shared/channel-preset.ts';

// A controllable clock: the engine runs at a fixed moment unless a test moves it.
let clock = Date.parse('2026-12-22T12:00:03Z');
const D = 2;
const seg = (n: number) => new Date(Date.parse('2026-12-22T00:00:00Z') + (n + 0.5) * D * 1000).getTime();
let engine: Engine;
let server: http.Server;
let base: string;

const preset = (id: string) => ({ ...defaultPreset(id, id), segmentDuration: D, renditions: ['360p'] });
const get = async (p: string, headers: Record<string, string> = {}) => {
  const r = await fetch(base + p, { headers });
  return { status: r.status, body: Buffer.from(await r.arrayBuffer()), headers: r.headers };
};
const post = async (p: string) => {
  const r = await fetch(base + p, { method: 'POST' });
  return {
    status: r.status,
    json: (await r.json()) as {
      ok: boolean;
      error?: string;
      events?: { type: string; seg: number }[];
      state: { status: string };
    },
  };
};

beforeAll(async () => {
  engine = await Engine.create({ ffmpeg: FFMPEG, now: () => clock, log: () => {} });
  await engine.startChannel(preset('one'));
  await engine.startChannel(preset('two'));
  server = http.createServer(createHandler(engine));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
  engine.close();
});

describe('engine HTTP handler', () => {
  it('serves /time and the channel list', async () => {
    expect((await get('/time')).body.toString()).toBe(new Date(clock).toISOString());
    const list = JSON.parse((await get('/api/channels')).body.toString()) as { id: string }[];
    expect(list.map((c) => c.id)).toEqual(['one', 'two']);
  });

  it('serves manifests with codec strings and the request-based UTCTiming URL', async () => {
    const master = await get('/ch/one/master.m3u8');
    expect(master.headers.get('content-type')).toBe('application/vnd.apple.mpegurl');
    expect(master.headers.get('access-control-allow-origin')).toBe('*');
    expect(master.body.toString()).toMatch(/CODECS="avc1\.42C01E,mp4a\.40\.2"/);
    const mpd = (await get('/ch/one/manifest.mpd')).body.toString();
    expect(mpd).toContain(`value="${base}/time"`);
    expect((await get('/ch/one/360p.m3u8')).body.toString()).toContain('#EXT-X-MAP:URI="360p/init.mp4"');
    expect((await get('/ch/one/1080p.m3u8')).status).toBe(404); // not in this channel's ladder
    expect((await get('/ch/nope/master.m3u8')).status).toBe(404);
  });

  it('serves segments: 200 in the window (DASH $Time$ = same bytes), 404 future, 410 too old', async () => {
    const state = JSON.parse((await get('/api/ch/one/state')).body.toString()) as {
      liveEdge: number;
      windowStart: number;
    };
    const n = state.liveEdge;
    const a = await get(`/ch/one/360p/${n}.m4s`);
    expect(a.status).toBe(200);
    expect(a.headers.get('content-type')).toBe('video/iso.segment');
    expect(a.headers.get('x-render-ms')).not.toBeNull();
    expect(inspectMedia(a.body).tfdt).toBe(BigInt(n) * BigInt(D * 90000));
    expect((await get(`/ch/one/360p/t${n * D * 90000}.m4s`)).body.equals(a.body)).toBe(true);
    expect((await get(`/ch/one/360p/t${n * D * 90000 + 1}.m4s`)).status).toBe(404);
    expect((await get(`/ch/one/360p/${n + 1}.m4s`)).status).toBe(404);
    expect((await get(`/ch/one/360p/${state.windowStart - 1}.m4s`)).status).toBe(410);
    expect((await get(`/ch/one/audio/${n}.m4s`)).status).toBe(200);
    expect((await get(`/ch/one/sub_hu/${n}.vtt`)).body.toString()).toMatch(/\[HU\] \d\d:\d\d:\d\d · Program \d+/);
    expect((await get(`/ch/one/sub_hu/${n}.m4s`)).status).toBe(200);
    expect((await get(`/ch/one/audio/${n}.vtt`)).status).toBe(404);
    expect((await get('/ch/one/sub_en/init.mp4')).body.includes(Buffer.from('wvtt'))).toBe(true);
  });

  it('runs the live controls through the state machine, and says why a transition is rejected', async () => {
    const pc = await post('/api/ch/two/program-change');
    expect(pc.status).toBe(200);
    expect(pc.json.events?.[0]?.type).toBe('programChange');
    expect((await post('/api/ch/two/outage')).json.events?.[0]?.type).toBe('outageStart');
    const rejected = await post('/api/ch/two/program-change');
    expect(rejected.status).toBe(409);
    expect(rejected.json.error).toBe('Program change is not possible: the stream is in an outage');
    expect((await post('/api/ch/two/outage')).json.events?.[0]?.type).toBe('outageEnd');
    expect((await post('/api/ch/two/end')).json.state.status).toBe('ended');
    expect((await post('/api/ch/two/outage')).status).toBe(409); // POC bug: outage while ended
    const live = await post('/api/ch/two/go-live');
    expect(live.json.events?.map((e) => e.type)).toEqual(['goLive', 'programChange']);
    expect((await fetch(`${base}/api/ch/two/nonsense`, { method: 'POST' })).status).toBe(404);
    expect((await get('/api/ch/two/end')).status).toBe(405);
    // The other channel is untouched.
    const one = JSON.parse((await get('/api/ch/one/state')).body.toString()) as { events: unknown[] };
    expect(one.events).toEqual([]);
  });

  it('schedules at a chosen segment with ?at=, never too soon', async () => {
    const s = JSON.parse((await get('/api/ch/one/state')).body.toString()) as { nextBoundary: number };
    const too = await post(`/api/ch/one/outage?at=${s.nextBoundary - 1}`);
    expect(too.status).toBe(409);
    const ok = await post(`/api/ch/one/outage?at=${s.nextBoundary + 4}`);
    expect(ok.json.events?.[0]?.seg).toBe(s.nextBoundary + 4);
    expect((await post('/api/ch/one/outage')).json.events?.[0]).toMatchObject({
      type: 'outageEnd',
      seg: s.nextBoundary + 4,
    });
  });

  it('counts players by IP + user agent, never the preview', async () => {
    await get('/ch/one/360p.m3u8', { 'user-agent': 'PlayerA' });
    await get('/ch/one/360p.m3u8', { 'user-agent': 'PlayerB' });
    await get('/ch/one/360p.m3u8', { 'user-agent': 'Preview', [PREVIEW_HEADER]: '1' });
    const s = JSON.parse((await get('/api/ch/one/state')).body.toString()) as { players: number };
    expect(s.players).toBeGreaterThanOrEqual(2);
    const before = s.players;
    await get('/ch/one/360p.m3u8', { 'user-agent': 'Preview', [PREVIEW_HEADER]: '1' });
    expect((JSON.parse((await get('/api/ch/one/state')).body.toString()) as { players: number }).players).toBe(before);
  });

  it('follows time: the window moves as the clock does', async () => {
    const before = JSON.parse((await get('/api/ch/one/state')).body.toString()) as { liveEdge: number };
    clock = seg(before.liveEdge + 4);
    const after = JSON.parse((await get('/api/ch/one/state')).body.toString()) as { liveEdge: number };
    expect(after.liveEdge).toBe(before.liveEdge + 3);
  });

  it('answers the control API with 403 unless the request comes from this Mac', async () => {
    const handler = createHandler(engine);
    const call = (remoteAddress: string, url: string, method = 'GET') =>
      new Promise<number>((resolve) => {
        const req = { url, method, headers: {}, socket: { remoteAddress } } as unknown as http.IncomingMessage;
        let status = 0;
        const res = {
          headersSent: false,
          writeHead: (s: number) => (status = s),
          end: () => resolve(status),
        } as unknown as http.ServerResponse;
        handler(req, res);
      });
    for (const remote of ['192.168.1.20', '::ffff:10.0.0.3', 'fe80::1']) {
      expect(await call(remote, '/api/channels')).toBe(403);
      expect(await call(remote, '/api/ch/one/program-change', 'POST')).toBe(403);
      expect(await call(remote, '/time')).toBe(200);
    }
    for (const remote of ['127.0.0.1', '::1', '::ffff:127.0.0.1'])
      expect(await call(remote, '/api/channels')).toBe(200);
  });

  it('lists the running channels publicly and counts /time requests per scheme', async () => {
    expect(JSON.parse((await get('/channels.json')).body.toString())).toEqual([
      { id: 'one', name: 'one', status: 'live' },
      { id: 'two', name: 'two', status: expect.any(String) as string },
    ]);
    await get('/time');
    const stats = JSON.parse((await get('/api/stats')).body.toString()) as { requests: { time: { http: number } } };
    expect(stats.requests.time.http).toBeGreaterThanOrEqual(1);
  });

  it('normalises IPv4-mapped client addresses', () => {
    expect(clientIp({ socket: { remoteAddress: '::ffff:192.168.1.5' } } as http.IncomingMessage)).toBe('192.168.1.5');
    expect(clientIp({ socket: { remoteAddress: 'fe80::1' } } as http.IncomingMessage)).toBe('fe80::1');
  });

  it('refuses a second start of a running channel and an invalid preset', async () => {
    await expect(engine.startChannel(preset('one'))).rejects.toThrow('already running');
    await expect(engine.startChannel({ ...preset('x'), segmentDuration: 5 })).rejects.toThrow('invalid channel preset');
    expect(engine.stopChannel('two')).toBe(true);
    expect((await get('/ch/two/master.m3u8')).status).toBe(404);
  });
});
