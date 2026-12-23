// `yarn test:integration`: a fresh engine with three channels on the real stream server (dual stack, HTTP + HTTPS on
// 7357 / 7358 or the next free ports, a temporary CA that is never installed anywhere: this process and the test
// Chrome trust it explicitly).
//   server  both schemes on IPv4/IPv6, .local and the LAN address; /ca; control API closed to the network; test page
//   A  Default settings, DVR on (30 min)              → verify over HTTP (the POC's verify, ported)
//   B  2 s segments, 25 fps, 720p + 360p, DVR off      → verify over HTTPS, at the same time as A
//   C  Default settings, DVR on (30 min)              → headless Chrome over HTTPS: hls.js, Shaka (DASH + HLS),
//                                                       dash.js 4/5, from the app's test page (no internet)
// Then render times are compared with the measured render cost (docs/engine.md, "Render cost"). Needs FFmpeg and
// mkcert (vendor/) and Chrome.
//
//   yarn test:integration                       everything (~10 min)
//   yarn test:integration --only verify         only the server and verify checks (A and B)
//   yarn test:integration --only browser        only the browser checks; ONLY=basic|outage filters scenarios
//   yarn test:integration --browser-scheme http the browser checks over plain HTTP
import { X509Certificate, createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { parseArgs } from 'node:util';
import { resolveFfmpegPaths, resolveMkcertPath } from '../../src/engine/binaries.ts';
import { CertManager } from '../../src/engine/certs.ts';
import { Engine } from '../../src/engine/engine.ts';
import { statsSummary } from '../../src/engine/http.ts';
import { devPlayerAssets } from '../../src/engine/player-assets.ts';
import { StreamServer } from '../../src/engine/server.ts';
import { defaultPreset, type ChannelPreset } from '../../src/shared/channel-preset.ts';
import { browserCheck } from './browser-check.ts';
import { Report } from './lib.ts';
import { serverCheck } from './server-check.ts';
import { verifyChannel } from './verify.ts';

const { values } = parseArgs({
  options: { only: { type: 'string' }, 'browser-scheme': { type: 'string', default: 'https' } },
});
const runVerify = !values.only || values.only === 'verify';
const runBrowser = !values.only || values.only === 'browser';
const browserScheme = values['browser-scheme'] === 'http' ? 'http' : 'https';

const root = path.join(import.meta.dirname, '..', '..');
const vendor = path.join(root, 'vendor');
const bin = resolveFfmpegPaths(vendor);

const a: ChannelPreset = { ...defaultPreset('it-a', 'A · default, DVR'), dvr: { enabled: true, windowMinutes: 30 } };
const b: ChannelPreset = {
  ...defaultPreset('it-b', 'B · 2 s, 25 fps'),
  segmentDuration: 2,
  frameRate: 25,
  renditions: ['720p', '360p'],
  overlay: { clock: true, rendition: true, program: true, segment: true },
};
const c: ChannelPreset = { ...defaultPreset('it-c', 'C · browser'), dvr: { enabled: true, windowMinutes: 30 } };

const tlsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-it-tls-'));
const certs = new CertManager({ mkcert: resolveMkcertPath(vendor), dir: tlsDir });
const engine = await Engine.create({ ffmpeg: bin.ffmpeg, log: (m) => console.log(`[engine] ${m}`) });
const server = await StreamServer.start({
  engine,
  certs,
  player: devPlayerAssets(root),
  log: (m) => console.log(`[server] ${m}`),
});
const caPem = certs.caPem()!;
// This process trusts the temporary CA (fetch over HTTPS); nothing else does.
tls.setDefaultCACertificates([...tls.getCACertificates('default'), caPem.toString()]);
/** For Chrome's --ignore-certificate-errors-spki-list: the server certificate's and the CA's public keys. */
const spki = [fs.readFileSync(path.join(tlsDir, 'server-cert.pem')), caPem].map((pem) =>
  createHash('sha256')
    .update(new X509Certificate(pem).publicKey.export({ type: 'spki', format: 'der' }))
    .digest('base64'),
);
const httpBase = `http://127.0.0.1:${server.ports.http}`;
const httpsBase = `https://localhost:${server.ports.https}`;
console.log(`server on ${httpBase} and ${httpsBase}`);

const reports: Report[] = [];
const t0 = Date.now();
try {
  const t = performance.now();
  await Promise.all([a, b, c].map((p) => engine.startChannel(p)));
  console.log(`3 channels started in ${(performance.now() - t).toFixed(0)} ms`);

  const sr = new Report('server');
  reports.push(sr);
  await serverCheck(server, caPem, c.id, sr).catch((e: unknown) =>
    sr.line('FAIL', `aborted: ${(e as Error).stack ?? String(e)}`),
  );

  const jobs: Promise<void>[] = [];
  if (runVerify) {
    for (const [p, label, base] of [
      [a, 'A', httpBase],
      [b, 'B', httpsBase],
    ] as const) {
      const r = new Report(label);
      reports.push(r);
      r.info(`over ${base}`);
      jobs.push(
        verifyChannel(base, p.id, bin, r).catch((e: unknown) =>
          r.line('FAIL', `aborted: ${(e as Error).stack ?? String(e)}`),
        ),
      );
    }
  }
  let browserReport: Report | null = null;
  if (runBrowser) {
    const r = new Report('browser');
    browserReport = r;
    reports.push(r);
    const base = browserScheme === 'https' ? httpsBase : httpBase;
    const lan = server.network.addresses[0];
    const lanBase =
      lan && `${browserScheme}://${lan}:${browserScheme === 'https' ? server.ports.https : server.ports.http}`;
    r.info(`over ${base}`);
    jobs.push(
      browserCheck(base, c.id, r, { only: process.env.ONLY, spki, lanBase }).catch((e: unknown) =>
        r.line('FAIL', `aborted: ${(e as Error).stack ?? String(e)}`),
      ),
    );
  }
  await Promise.all(jobs);
  // The POC bug: UTCTiming always said http://, blocked as mixed content on HTTPS pages, so dash.js silently used the
  // device clock. dash.js must now fetch /time over HTTPS (Shaka never fetches it with a SegmentTimeline MPD).
  if (browserReport && browserScheme === 'https' && (!process.env.PLAYERS || process.env.PLAYERS.includes('dash.js')))
    browserReport.ok(
      server.requests.time.https > 0,
      `dash.js synced its clock over HTTPS: ${server.requests.time.https} /time requests on HTTPS, ${server.requests.time.http} on HTTP`,
    );

  // ---------- render times vs the measured render cost (docs/engine.md, "Render cost")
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
  await server.close();
  engine.close();
  fs.rmSync(tlsDir, { recursive: true, force: true });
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
