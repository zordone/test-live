// POC server: JIT live channel served as HLS + DASH from the same CMAF segments.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { AAC_FRAME, AUDIO_RATE, CACHE_BYTES, HOST, PORT, channel, windowSegments } from './config.ts';
import { Timeline } from './timeline.ts';
import { audio, audioFrameRange, codecOfInit, prepareAudio, prepareVideoInit, renderAudio, renderVideo, renderVtt, renderWvtt, stats, videoInit, wvttInitFor } from './render.ts';
import { DASH_GAPS, HLS_GAPS, dashMpd, hlsMaster, hlsMedia } from './manifests.ts';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const tl = new Timeline();

// ---------- LRU cache with in-flight de-duplication ----------
const cache = new Map<string, Buffer>();
let cacheBytes = 0;
const inflight = new Map<string, Promise<Buffer>>();
async function cached(key: string, make: () => Promise<Buffer> | Buffer): Promise<Buffer> {
  const hit = cache.get(key);
  if (hit) { cache.delete(key); cache.set(key, hit); return hit; }
  const pending = inflight.get(key);
  if (pending) return pending;
  const p = (async () => {
    const buf = await make();
    cache.set(key, buf); cacheBytes += buf.length;
    for (const [k, v] of cache) { if (cacheBytes <= CACHE_BYTES) break; cache.delete(k); cacheBytes -= v.length; }
    return buf;
  })();
  inflight.set(key, p);
  try { return await p; } finally { inflight.delete(key); }
}

// ---------- pre-render the live edge for renditions players are using ----------
const lastRequested = new Map<string, number>(); // rendition id -> ms
function prerender(n: number) {
  const now = Date.now();
  for (const r of channel.renditions) {
    if (now - (lastRequested.get(r.id) ?? 0) > 30_000) continue;
    if (!tl.exists(n)) continue;
    tl.commit(n);
    cached(`${r.id}/${n}`, () => renderVideo(r, n, tl)).catch((e) => console.error('prerender', e.message));
  }
}
let lastPrerendered = -1;
setInterval(() => {
  const cur = tl.currentSeg();
  if (cur !== lastPrerendered) { lastPrerendered = cur; prerender(cur); } // render while it is still "in production"
}, 250).unref();

// ---------- HTTP ----------
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': '*', 'Access-Control-Expose-Headers': '*' };
const TYPES: Record<string, string> = { m3u8: 'application/vnd.apple.mpegurl', mpd: 'application/dash+xml', mp4: 'video/mp4', m4s: 'video/iso.segment', vtt: 'text/vtt; charset=utf-8', html: 'text/html; charset=utf-8', json: 'application/json' };

function send(res: http.ServerResponse, status: number, body: string | Buffer, type = 'text/plain; charset=utf-8', extra: Record<string, string> = {}) {
  res.writeHead(status, { ...CORS, 'Content-Type': type, 'Cache-Control': 'no-store', ...extra });
  res.end(body);
}

/** 404 for segments that are in the future or never existed (outage/ended); 410 for ones that fell out of the window. */
function segmentStatus(n: number): number {
  if (!tl.exists(n)) return 404;
  if (n > tl.currentSeg() ) return 404;
  if (n < tl.windowStart()) return 410;
  return 200;
}

/**
 * DASH $Time$ URLs (`<track>/t<time>.m4s`) are aliases of the segment-number URLs HLS uses: same cache entry, same bytes.
 * Returns the segment number, or null if the time is not a segment start of that track.
 */
function segmentFromTime(id: string, t: number): number | null {
  if (channel.renditions.some((r) => r.id === id)) { const d = channel.segDur * 90000; return t % d === 0 ? t / d : null; }
  if (id.startsWith('sub_')) { const d = channel.segDur * 1000; return t % d === 0 ? t / d : null; }
  if (id === 'audio') {
    if (t % AAC_FRAME) return null;
    const guess = Math.floor(t / (channel.segDur * AUDIO_RATE));
    for (const n of [guess, guess + 1, guess - 1]) if (audioFrameRange(n).first * AAC_FRAME === t) return n;
  }
  return null;
}

const segErrors = { 404: 0, 410: 0 } as Record<number, number>;

const codecs = () => Object.fromEntries(channel.renditions.map((r) => [r.id, codecOfInit(videoInit[r.id])]));

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? HOST}`);
  const p = url.pathname;
  if (req.method === 'OPTIONS') return send(res, 204, '');
  try {
    if (req.method === 'POST' && p.startsWith('/api/')) {
      const map: Record<string, Parameters<Timeline['add']>[0]> = { '/api/program-change': 'programChange', '/api/outage': 'outageStart', '/api/end': 'end', '/api/go-live': 'goLive' };
      const type = map[p];
      if (!type) return send(res, 404, 'unknown action');
      const ev = tl.add(type);
      console.log('[event]', JSON.stringify(ev));
      return send(res, 'error' in ev ? 409 : 200, JSON.stringify(ev), TYPES.json);
    }
    if (p === '/api/state') return send(res, 200, JSON.stringify(tl.state(), null, 2), TYPES.json);
    if (p === '/api/stats') {
      const v = stats.video;
      return send(res, 200, JSON.stringify({ renders: v.count, avgMs: v.count ? +(v.totalMs / v.count).toFixed(1) : 0, maxMs: +v.maxMs.toFixed(1), avgCpuMs: v.count ? +(v.cpuMs / v.count).toFixed(1) : 0,
        byRendition: Object.fromEntries(Object.entries(v.byRendition).map(([k, x]) => [k, +(x.totalMs / x.count).toFixed(1)])), segment404: segErrors[404], segment410: segErrors[410], cacheEntries: cache.size, cacheMB: +(cacheBytes / 1048576).toFixed(1) }, null, 2), TYPES.json);
    }
    if (p === '/time') return send(res, 200, new Date().toISOString(), 'text/plain');
    if (p === '/' || p === '/player.html') return send(res, 200, await fs.readFile(path.join(PUBLIC, 'player.html')), TYPES.html);

    const m = /^\/ch\/default\/(.+)$/.exec(p);
    if (!m) return send(res, 404, 'not found');
    let f = m[1];
    if (f === 'master.m3u8') return send(res, 200, hlsMaster(codecs()), TYPES.m3u8);
    if (f === 'manifest.mpd') return send(res, 200, dashMpd(tl, codecs(), `http://${req.headers.host}/time`), TYPES.mpd);
    let mm: RegExpExecArray | null;
    if ((mm = /^([\w]+)\/t(\d+)\.m4s$/.exec(f))) {
      const n = segmentFromTime(mm[1], Number(mm[2]));
      if (n === null) return send(res, 404, 'not a segment start');
      f = `${mm[1]}/${n}.m4s`;
    }
    if ((mm = /^([\w]+)\.m3u8$/.exec(f))) {
      const id = mm[1];
      if (channel.renditions.some((r) => r.id === id)) { lastRequested.set(id, Date.now()); return send(res, 200, hlsMedia(tl, { kind: 'video', id }), TYPES.m3u8); }
      if (id === 'audio') return send(res, 200, hlsMedia(tl, { kind: 'audio' }), TYPES.m3u8);
      const sub = channel.subtitleLangs.find((s) => `sub_${s.code}` === id);
      if (sub) return send(res, 200, hlsMedia(tl, { kind: 'sub', code: sub.code }), TYPES.m3u8);
      return send(res, 404, 'no such playlist');
    }
    if ((mm = /^([\w]+)\/init\.mp4$/.exec(f))) {
      const id = mm[1];
      if (videoInit[id]) return send(res, 200, videoInit[id], TYPES.mp4);
      if (id === 'audio') return send(res, 200, audio.init, TYPES.mp4);
      const sub = channel.subtitleLangs.find((s) => `sub_${s.code}` === id);
      if (sub) return send(res, 200, wvttInitFor(sub.lang3), TYPES.mp4);
      return send(res, 404, 'no such init');
    }
    if ((mm = /^([\w]+)\/(\d+)\.(m4s|vtt)$/.exec(f))) {
      const [, id, ns, ext] = mm;
      const n = Number(ns);
      const status = segmentStatus(n);
      if (status !== 200) segErrors[status]++;
      if (status !== 200) return send(res, status, status === 410 ? 'gone (outside time-shift window)' : 'not available');
      const rend = channel.renditions.find((r) => r.id === id);
      const sub = channel.subtitleLangs.find((s) => `sub_${s.code}` === id);
      let body: Buffer;
      if (rend && ext === 'm4s') {
        lastRequested.set(id, Date.now());
        tl.commit(n);
        const t0 = performance.now();
        body = await cached(`${id}/${n}`, () => renderVideo(rend, n, tl));
        res.setHeader('X-Render-Ms', (performance.now() - t0).toFixed(1));
        if (n + 1 <= tl.currentSeg()) prerender(n + 1);
      } else if (id === 'audio' && ext === 'm4s') {
        body = await cached(`audio/${n}`, () => renderAudio(n));
      } else if (sub && ext === 'vtt') {
        tl.commit(n);
        body = await cached(`vtt_${sub.code}/${n}`, () => Buffer.from(renderVtt(n, tl, sub.prefix)));
      } else if (sub && ext === 'm4s') {
        tl.commit(n);
        body = await cached(`wvtt_${sub.code}/${n}`, () => renderWvtt(n, tl, sub.prefix));
      } else return send(res, 404, 'no such track');
      return send(res, 200, body, TYPES[ext]);
    }
    return send(res, 404, 'not found');
  } catch (e) {
    console.error(e);
    return send(res, 500, String((e as Error).message));
  }
});

const a = await prepareAudio();
console.log(`[audio] loop of ${a.loopFrames} AAC frames (${a.loopSec}s) from ${a.totalEncodedFrames} encoded frames`);
await prepareVideoInit(tl);
console.log('[video] init segments ready:', codecs());
/** Base URLs to print: localhost, plus <hostname>.local and the en0 (Wi-Fi/Ethernet) IPv4 when listening on all interfaces. */
function baseUrls() {
  const local = HOST === '0.0.0.0' || HOST === '::' ? '127.0.0.1' : HOST;
  const urls = [`http://${local}:${PORT}`];
  if (HOST === '0.0.0.0' || HOST === '::') {
    const host = os.hostname().replace(/\.local$/, '');
    urls.push(`http://${host}.local:${PORT}`);
    const en0 = os.networkInterfaces().en0?.find((i) => i.family === 'IPv4' && !i.internal);
    if (en0) urls.push(`http://${en0.address}:${PORT}`);
  }
  return urls;
}

server.listen(PORT, HOST, () => {
  const urls = baseUrls();
  console.log(`Test Live POC listening on ${HOST}:${PORT}${urls.length > 1 ? ' (LAN access ON — anyone on this network can reach it)' : ' (this Mac only)'}`);
  for (const u of urls) {
    console.log(`  Player ${u}/player.html`);
    console.log(`  HLS    ${u}/ch/default/master.m3u8`);
    console.log(`  DASH   ${u}/ch/default/manifest.mpd`);
  }
  console.log(`  DVR ${channel.dvr ? 'on' : 'off'} (${windowSegments()} segments), program nominal ${channel.programNominal}s, HLS gaps: ${HLS_GAPS}, DASH gaps: ${DASH_GAPS}`);
});
