// The engine's HTTP request handler: stream routes (HLS, DASH, segments), /time, /channels.json and the control API
// (this Mac only). The listeners, /ca and the test page are server.ts's job.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { TLSSocket } from 'node:tls';
import { PREVIEW_HEADER } from './constants.ts';
import type { ChannelRuntime } from './channel-runtime.ts';
import type { Engine } from './engine.ts';
import { isLoopback } from './net.ts';
import type { LiveAction } from '../shared/live-state.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Expose-Headers': '*',
};

export const CONTENT_TYPES = {
  m3u8: 'application/vnd.apple.mpegurl',
  mpd: 'application/dash+xml',
  mp4: 'video/mp4',
  m4s: 'video/iso.segment',
  vtt: 'text/vtt; charset=utf-8',
  json: 'application/json; charset=utf-8',
  text: 'text/plain; charset=utf-8',
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  /** What iOS needs to offer the CA as a configuration profile. */
  caCert: 'application/x-x509-ca-cert',
} as const;

export type Handler = (req: IncomingMessage, res: ServerResponse) => void;
/** Gets requests no engine route matched; returns false to let the handler answer 404. */
export type Fallback = (req: IncomingMessage, res: ServerResponse, url: URL) => boolean | Promise<boolean>;

/** Request counters for checks: `/time` per scheme shows whether players sync their clock over HTTPS too. */
export interface RequestStats {
  time: { http: number; https: number };
}

export interface HandlerOptions {
  fallback?: Fallback;
  stats?: RequestStats;
}

/**
 * Streams carry `no-store`: a channel restarted with other settings serves different bytes under the same URLs, and
 * a 404 for a segment that doesn't exist yet must not stick. (The test page's libraries are cached: server.ts.)
 */
export function send(
  res: ServerResponse,
  status: number,
  body: string | Buffer,
  type: string = CONTENT_TYPES.text,
  extra: Record<string, string> = {},
): void {
  res.writeHead(status, { ...CORS, 'Content-Type': type, 'Cache-Control': 'no-store', ...extra });
  res.end(body);
}
const json = (res: ServerResponse, status: number, body: unknown) =>
  send(res, status, JSON.stringify(body, null, 2), CONTENT_TYPES.json);

/** `::ffff:192.168.1.5` → `192.168.1.5`. */
export function clientIp(req: IncomingMessage): string {
  return (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
}

export function requestScheme(req: IncomingMessage): 'http' | 'https' {
  return (req.socket as Partial<TLSSocket>).encrypted ? 'https' : 'http';
}

const CONTROL_ROUTES: Record<string, (ch: ChannelRuntime) => LiveAction> = {
  'program-change': () => 'programChange',
  // A toggle: start while live, end during an outage (and rejected by the state machine while ended).
  outage: (ch) => (ch.timeline.status() === 'outage' ? 'outageEnd' : 'outageStart'),
  end: () => 'end',
  'go-live': () => 'goLive',
};

export function createHandler(engine: Engine, opts: HandlerOptions = {}): Handler {
  const stats = opts.stats ?? { time: { http: 0, https: 0 } };
  return (req, res) => {
    handle(engine, req, res, stats, opts.fallback).catch((e: unknown) => {
      if (!res.headersSent) send(res, 500, (e as Error).message);
      else res.destroy();
    });
  };
}

async function handle(
  engine: Engine,
  req: IncomingMessage,
  res: ServerResponse,
  stats: RequestStats,
  fallback?: Fallback,
): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const p = url.pathname;
  const method = req.method ?? 'GET';
  if (method === 'OPTIONS') return send(res, 204, '');

  if (p === '/time') {
    stats.time[requestScheme(req)]++;
    return send(res, 200, new Date(engine.now()).toISOString());
  }

  // Live controls and the app API: this Mac only. Streams are open to the network; controlling them is not.
  if (p.startsWith('/api/')) {
    if (!isLoopback(req.socket.remoteAddress))
      return send(res, 403, 'The control API is only available on the Mac that runs Test Live.');
    return api(engine, res, url, method, stats);
  }

  // Public and read-only: which channels run (for the test page's channel picker, also on phones).
  if (p === '/channels.json' && (method === 'GET' || method === 'HEAD'))
    return json(
      res,
      200,
      engine.channels().map((c) => ({ id: c.id, name: c.preset.name, status: c.timeline.status() })),
    );

  const m = /^\/ch\/([^/]+)\/(.+)$/.exec(p);
  if (m && (method === 'GET' || method === 'HEAD')) {
    const ch = engine.channel(m[1]!);
    if (!ch) return send(res, 404, 'channel not running');
    ch.players.seen(
      clientIp(req),
      req.headers['user-agent'] ?? '',
      engine.now(),
      req.headers[PREVIEW_HEADER] !== undefined,
    );
    return stream(ch, req, res, m[2]!);
  }

  if (fallback && (await fallback(req, res, url))) return;
  return send(res, 404, 'not found');
}

function api(engine: Engine, res: ServerResponse, url: URL, method: string, stats: RequestStats): void {
  const p = url.pathname;
  if (p === '/api/channels' && method === 'GET')
    return json(
      res,
      200,
      engine.channels().map((c) => c.state()),
    );
  if (p === '/api/stats' && method === 'GET') return json(res, 200, { ...statsSummary(engine), requests: stats });

  const m = /^\/api\/ch\/([^/]+)\/([a-z-]+)$/.exec(p);
  if (!m) return send(res, 404, 'unknown API route');
  const ch = engine.channel(m[1]!);
  if (!ch) return send(res, 404, 'channel not running');
  const action = m[2]!;
  if (action === 'state') return method === 'GET' ? json(res, 200, ch.state()) : send(res, 405, 'use GET');

  const route = CONTROL_ROUTES[action];
  if (!route) return send(res, 404, 'unknown action');
  if (method !== 'POST') return send(res, 405, 'use POST');
  // ?at=<segment>: schedule at a chosen future boundary (e.g. an outage at a given alignment).
  const atParam = url.searchParams.get('at');
  const at = atParam === null ? undefined : Number(atParam);
  const result = ch.apply(route(ch), at);
  return json(res, result.ok ? 200 : 409, { ...result, state: ch.state() });
}

async function stream(ch: ChannelRuntime, req: IncomingMessage, res: ServerResponse, file: string): Promise<void> {
  if (file === 'master.m3u8') return send(res, 200, ch.masterPlaylist(), CONTENT_TYPES.m3u8);
  if (file === 'manifest.mpd') {
    const timeUrl = `${requestScheme(req)}://${req.headers.host ?? 'localhost'}/time`;
    return send(res, 200, ch.mpd(timeUrl), CONTENT_TYPES.mpd);
  }

  let mm = /^([\w-]+)\.m3u8$/.exec(file);
  if (mm) {
    const pl = ch.mediaPlaylist(mm[1]!);
    return pl === null ? send(res, 404, 'no such playlist') : send(res, 200, pl, CONTENT_TYPES.m3u8);
  }

  mm = /^([\w-]+)\/init\.mp4$/.exec(file);
  if (mm) {
    const init = ch.initSegment(mm[1]!);
    return init ? send(res, 200, init.body, CONTENT_TYPES.mp4) : send(res, 404, 'no such init segment');
  }

  // DASH $Time$ URLs alias the segment-number URLs: same cache entry, same bytes.
  mm = /^([\w-]+)\/t(\d+)\.m4s$/.exec(file);
  if (mm) {
    const n = ch.segmentFromTime(mm[1]!, Number(mm[2]));
    if (n === null) return send(res, 404, 'not a segment start');
    return segment(ch, res, mm[1]!, n, 'm4s');
  }

  mm = /^([\w-]+)\/(\d+)\.(m4s|vtt)$/.exec(file);
  if (mm) return segment(ch, res, mm[1]!, Number(mm[2]), mm[3] as 'm4s' | 'vtt');

  return send(res, 404, 'not found');
}

async function segment(
  ch: ChannelRuntime,
  res: ServerResponse,
  track: string,
  n: number,
  ext: 'm4s' | 'vtt',
): Promise<void> {
  const r = await ch.segment(track, n, ext);
  if (!r) return send(res, 404, 'no such track');
  if (r.status !== 200) return send(res, r.status, r.reason);
  const extra: Record<string, string> = r.renderMs === undefined ? {} : { 'X-Render-Ms': r.renderMs.toFixed(1) };
  return send(res, 200, r.body, ext === 'vtt' ? CONTENT_TYPES.vtt : CONTENT_TYPES.m4s, extra);
}

/** Render times per rendition (averages), segment errors and cache use. */
export function statsSummary(engine: Engine) {
  const s = engine.stats();
  const round = (x: number) => Math.round(x * 10) / 10;
  return {
    ...s,
    perChannel: Object.fromEntries(
      Object.entries(s.perChannel).map(([id, c]) => [
        id,
        {
          segment404: c.segment404,
          segment410: c.segment410,
          initMismatches: c.initMismatches,
          renders: Object.fromEntries(
            Object.entries(c.renders).map(([r, x]) => [
              r,
              {
                count: x.count,
                avgMs: round(x.totalMs / x.count),
                maxMs: round(x.maxMs),
                avgCpuMs: round(x.cpuMs / x.count),
              },
            ]),
          ),
        },
      ]),
    ),
  };
}
