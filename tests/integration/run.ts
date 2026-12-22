// `yarn test:integration`: starts a fresh engine with three channels at once and checks them over HTTP.
//   A  Default settings, DVR on (30 min)              → verify (the ported poc/scripts/verify.ts)
//   B  2 s segments, 25 fps, 720p + 360p, DVR off      → verify, at the same time as A
//   C  Default settings, DVR on (30 min)              → headless Chrome: hls.js, Shaka (DASH + HLS), dash.js 4/5
// Then render times are compared with docs/spikes.md §3. Needs FFmpeg (vendor/), Chrome, and internet for the
// player libraries (jsDelivr) until M2 bundles them.
//
//   yarn test:integration                     everything (~8 min)
//   yarn test:integration --only verify       only the verify checks (A and B)
//   yarn test:integration --only browser      only the browser checks; ONLY=basic|join filters scenarios
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { resolveFfmpegPaths } from '../../src/engine/binaries.ts';
import { Engine } from '../../src/engine/engine.ts';
import { createHandler, statsSummary } from '../../src/engine/http.ts';
import { defaultPreset, type ChannelPreset } from '../../src/shared/channel-preset.ts';
import { browserCheck } from './browser-check.ts';
import { Report } from './lib.ts';
import { verifyChannel } from './verify.ts';

const { values } = parseArgs({ options: { only: { type: 'string' } } });
const runVerify = !values.only || values.only === 'verify';
const runBrowser = !values.only || values.only === 'browser';

const root = path.join(import.meta.dirname, '..', '..');
const bin = resolveFfmpegPaths(path.join(root, 'vendor'));
const playerPage = fs.readFileSync(path.join(import.meta.dirname, 'player.html'));

const a: ChannelPreset = { ...defaultPreset('it-a', 'A · default, DVR'), dvr: { enabled: true, windowMinutes: 30 } };
const b: ChannelPreset = {
  ...defaultPreset('it-b', 'B · 2 s, 25 fps'),
  segmentDuration: 2,
  frameRate: 25,
  renditions: ['720p', '360p'],
  overlay: { clock: true, rendition: true, program: true, segment: true },
};
const c: ChannelPreset = { ...defaultPreset('it-c', 'C · browser'), dvr: { enabled: true, windowMinutes: 30 } };

const engine = await Engine.create({ ffmpeg: bin.ffmpeg, log: (m) => console.log(`[engine] ${m}`) });
const server = http.createServer(
  createHandler(engine, (_req, res, url) => {
    if (url.pathname !== '/player.html') return false;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(playerPage);
    return true;
  }),
);
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
console.log(`engine on ${base}`);

const reports: Report[] = [];
const t0 = Date.now();
try {
  const t = performance.now();
  await Promise.all([a, b, c].map((p) => engine.startChannel(p)));
  console.log(`3 channels started in ${(performance.now() - t).toFixed(0)} ms`);

  const jobs: Promise<void>[] = [];
  if (runVerify) {
    for (const [p, label] of [
      [a, 'A'],
      [b, 'B'],
    ] as const) {
      const r = new Report(label);
      reports.push(r);
      jobs.push(
        verifyChannel(base, p.id, bin, r).catch((e: unknown) =>
          r.line('FAIL', `aborted: ${(e as Error).stack ?? String(e)}`),
        ),
      );
    }
  }
  if (runBrowser) {
    const r = new Report('browser');
    reports.push(r);
    jobs.push(
      browserCheck(base, c.id, r, process.env.ONLY).catch((e: unknown) =>
        r.line('FAIL', `aborted: ${(e as Error).stack ?? String(e)}`),
      ),
    );
  }
  await Promise.all(jobs);

  // ---------- render times vs docs/spikes.md §3
  // The spike timed one render at a time (wall: 1080p 159 / 720p 98 / 360p 68 ms per 6 s segment at 30 fps) and
  // measured the CPU while watched (11.4 / 5.2 / 1.5% of one core = FFmpeg CPU per segment ÷ 6 s). Here several
  // channels render in parallel, so wall times grow with contention: the comparison that holds is FFmpeg's CPU time
  // per render (limit 1.5× the spike), and wall time against the real-time criterion (< 10% of the segment).
  const r = new Report('render');
  reports.push(r);
  const spike: Record<string, { wallMs: number; cpuMs: number }> = {
    '1080p': { wallMs: 159, cpuMs: 0.114 * 6000 },
    '720p': { wallMs: 98, cpuMs: 0.052 * 6000 },
    '360p': { wallMs: 68, cpuMs: 0.015 * 6000 },
  };
  const stats = statsSummary(engine);
  for (const [id, chStats] of Object.entries(stats.perChannel)) {
    const preset = [a, b, c].find((p) => p.id === id)!;
    r.ok(
      chStats.initMismatches === 0,
      `${id}: init segments byte-stable across ${Object.values(chStats.renders).reduce((n, x) => n + x.count, 0)} renders`,
    );
    for (const [rend, x] of Object.entries(chStats.renders)) {
      const share = x.avgMs / (preset.segmentDuration * 1000);
      const ref = preset.segmentDuration === 6 && preset.frameRate === 30 ? spike[rend] : undefined;
      const detail = `${id} ${rend}: ${x.count} renders, wall avg ${x.avgMs} ms (max ${x.maxMs}) = ${(share * 100).toFixed(1)}% of the segment, FFmpeg CPU ${x.avgCpuMs} ms`;
      r.ok(share < 0.1, `${detail}${ref ? `; spike: wall ${ref.wallMs} ms, CPU ${ref.cpuMs.toFixed(0)} ms` : ''}`);
      if (ref)
        r.ok(
          x.avgCpuMs > 0 && x.avgCpuMs <= ref.cpuMs * 1.5,
          `${id} ${rend}: FFmpeg CPU per render within 1.5× the spike`,
        );
    }
  }
  r.info(
    `cache: ${stats.cache.entries} entries, ${(stats.cache.bytes / 1048576).toFixed(1)} MB; RSS ${(process.memoryUsage().rss / 1048576).toFixed(0)} MB`,
  );
} finally {
  server.close();
  engine.close();
}

console.log(`\n==== Summary (${((Date.now() - t0) / 60000).toFixed(1)} min)`);
let failures = 0;
for (const r of reports) {
  failures += r.failures;
  const counts = { PASS: 0, FAIL: 0, EXPECTED: 0 };
  for (const l of r.lines)
    for (const k of Object.keys(counts) as (keyof typeof counts)[]) if (l.startsWith(k)) counts[k]++;
  console.log(
    `[${r.prefix}] ${counts.PASS} passed, ${counts.FAIL} failed, ${counts.EXPECTED} expected player failures`,
  );
  for (const l of r.lines) if (!l.startsWith('PASS')) console.log(`    ${l}`);
}
console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
process.exit(failures ? 1 : 0);
