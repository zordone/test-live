// Plays the POC stream in headless Chrome (already installed locally) with hls.js, Shaka and dash.js via the DevTools protocol.
// Usage: node scripts/browser-check.ts [basic|outage|join|all]   (server must be running; players load from the jsDelivr CDN)
//   basic  – every player/format plays live with subtitles
//   outage – an outage STARTS mid-playback and later ENDS; the player must be back at live afterwards
//   join   – join during an outage; join right after one (gap at the live edge); seek back across a gap in the DVR window
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9333;
const BASE = process.env.BASE ?? 'http://127.0.0.1:8080';
const SEG = 6;
const mode = process.argv[2] ?? 'all';
const only = process.env.ONLY; // substring filter on case names
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-chrome-'));
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Reject after `ms` so nothing (a stuck CDP call, a player that never reaches a state) can hang the run. */
function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([p, new Promise<T>((_, rej) => { t = setTimeout(() => rej(new Error(`timeout after ${ms / 1000} s: ${what}`)), ms); })]).finally(() => clearTimeout(t));
}
const CASE_TIMEOUT = Number(process.env.CASE_TIMEOUT ?? 180) * 1000; // hard limit per scenario
const pages = new Set<Page>();

type Page = { evaluate: (expr: string) => Promise<any>; close: () => Promise<void> };
async function open(q: string): Promise<Page> {
  const url = `${BASE}/player.html?${q}&autoplay=1`;
  for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${PORT}/json/version`); break; } catch { await sleep(200); } }
  const t = await (await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0;
  const pending = new Map<number, (v: any) => void>();
  ws.addEventListener('message', (m) => { const d = JSON.parse(String(m.data)); if (d.id && pending.has(d.id)) { pending.get(d.id)!(d); pending.delete(d.id); } });
  const send = (method: string, params: object = {}) => new Promise<any>((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = async (expr: string) => (await within(send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }), 15000, `evaluate ${expr.slice(0, 40)}`)).result?.result?.value;
  const page: Page = { evaluate, close: async () => { pages.delete(page); ws.close(); await fetch(`http://127.0.0.1:${PORT}/json/close/${t.id}`).catch(() => {}); } };
  pages.add(page);
  return page;
}

const api = (p: string) => fetch(`${BASE}/api/${p}`, { method: p === 'state' || p === 'stats' ? 'GET' : 'POST' }).then((r) => r.json());
const state = () => api('state');
async function outageToggle() { const e = await api('outage'); return e as { type: string; seg: number }; }
async function untilEdge(pred: (s: any) => boolean) { for (let i = 0; i < 240; i++) { const s = await state(); if (pred(s)) return s; await sleep(500); } throw new Error('timeout waiting for the server live edge'); }
const report = (p: Page) => p.evaluate('window.__report()');
const fmt = (r: any) => `t=${r?.currentTime?.toFixed(1)} ${r?.videoHeight}p behind=${r?.behindLive?.toFixed(1)} rs=${r?.readyState}${r?.paused ? ' paused' : ''}`;

/** Media time (s since epoch) of the live edge = end of the last listed segment. */
const liveEdgeTime = (s: any) => (s.liveEdge + 1) * SEG;
/**
 * Player position as media time since the epoch. DASH players use the MPD timeline (= epoch seconds); HLS players
 * start their timeline at the playlist window (≈0), so map through the seekable end (= last listed segment end).
 */
const epochPos = (r: any, s: any) => (r.currentTime > 1e4 || !r.seekable ? r.currentTime : liveEdgeTime(s) - (r.seekable[1] - r.currentTime));
const toPlayerTime = (epochSec: number, r: any, s: any) => (r.currentTime > 1e4 || !r.seekable ? epochSec : r.seekable[1] - (liveEdgeTime(s) - epochSec));

let fail = 0;
const results: string[] = [];
function verdict(name: string, good: boolean, detail: string) {
  if (!good) fail++;
  const line = `${good ? 'PASS' : 'FAIL'}  ${name}: ${detail}`;
  results.push(line); console.log(line);
}

/** Playing = time advances ≥ 4 s within 6 s, no fatal error, a video frame; and (optionally) close to live. */
async function checkPlaying(p: Page, name: string, opts: { maxBehind?: number; cues?: boolean } = {}) {
  const a = await report(p); await sleep(6000); const b = await report(p);
  const s = await state();
  const lag = liveEdgeTime(s) - epochPos(b, s); // our own measure: distance to the server's live edge
  const advancing = b.currentTime > a.currentTime + 4;
  const nearLive = opts.maxBehind === undefined || lag <= opts.maxBehind;
  const cueOk = !opts.cues || b.activeCues?.some((t: string) => /\[(EN|HU)\] \d\d:\d\d:\d\d · Program \d+/.test(t));
  const good = advancing && nearLive && cueOk && b.errors.length === 0 && b.videoHeight > 0;
  verdict(name, good, `${fmt(a)} → ${fmt(b)}, ${lag.toFixed(1)} s behind server live edge${opts.cues ? `, cue ${JSON.stringify(b.activeCues)}` : ''}, errors ${JSON.stringify(b.errors)}, warnings ${JSON.stringify(b.warnings)}`);
  if (!good) console.log('      log:', JSON.stringify(b.log));
  return good;
}

const players = [
  { name: 'hls.js + HLS', q: 'fmt=hls&lib=hlsjs' },
  { name: 'Shaka + DASH', q: 'fmt=dash&lib=shaka' },
  { name: 'dash.js 4 + DASH', q: 'fmt=dash&lib=dashjs' },
  { name: 'dash.js 5 + DASH', q: 'fmt=dash&lib=dashjs&djsv=5' },
  { name: 'Shaka + HLS', q: 'fmt=hls&lib=shaka' },
];
const cases: { name: string; group: string; run: () => Promise<void> }[] = [];

// ---- basic
for (const pl of players) cases.push({ name: `${pl.name} plays live with subtitles`, group: 'basic', run: async () => {
  const p = await open(`${pl.q}&sub=${pl.q.includes('dash') ? 'en' : 'hu'}`);
  await sleep(15000);
  await checkPlaying(p, `${pl.name} plays live with subtitles`, { maxBehind: 40, cues: true });
  await p.close();
} });

// ---- outage starts mid-playback, then ends
for (const pl of players) cases.push({ name: `${pl.name}: outage mid-playback`, group: 'outage', run: async () => {
  const name = `${pl.name}: outage starts mid-playback, ends after ~24 s`;
  const p = await open(pl.q);
  await sleep(15000);
  const s404 = (await api('stats')).segment404;
  const on = await outageToggle();
  await untilEdge((s) => s.currentSeg >= on.seg + 4); // ~24 s of outage
  const mid = await report(p);
  const midStats = await api('stats');
  console.log(`      during outage: ${fmt(mid)} errors ${JSON.stringify(mid.errors)} warnings ${JSON.stringify(mid.warnings)}, segment 404s so far ${midStats.segment404 - s404}`);
  const off = await outageToggle();
  await untilEdge((s) => s.liveEdge >= off.seg);
  await sleep(24000); // give the player time to refresh and recover
  const ok = await checkPlaying(p, name, { maxBehind: 45 });
  const endStats = await api('stats');
  console.log(`      segment 404s during the whole case: ${endStats.segment404 - s404}`);
  void ok;
  await p.close();
} });

// ---- join during an outage, then the outage ends
for (const pl of players) cases.push({ name: `${pl.name}: join during outage`, group: 'join', run: async () => {
  const on = await outageToggle();
  await untilEdge((s) => s.currentSeg >= on.seg + 2);
  const p = await open(pl.q);
  await sleep(12000);
  const mid = await report(p);
  console.log(`      joined during outage: ${fmt(mid)} errors ${JSON.stringify(mid.errors)} warnings ${JSON.stringify(mid.warnings)}`);
  const off = await outageToggle();
  await untilEdge((s) => s.liveEdge >= off.seg);
  await sleep(24000);
  await checkPlaying(p, `${pl.name}: joined during an outage, plays after it ends`, { maxBehind: 45 });
  await p.close();
} });

// ---- join right after an outage: the gap sits at the live edge (hls.js start position lands inside it)
for (const pl of players) cases.push({ name: `${pl.name}: join with gap at live edge`, group: 'join', run: async () => {
  const on = await outageToggle();
  await untilEdge((s) => s.currentSeg >= on.seg + 3); // 3-4 segment gap (~18-24 s), about the default live delay
  const off = await outageToggle();
  await untilEdge((s) => s.liveEdge >= off.seg); // first segment after the gap is listed
  const p = await open(pl.q);
  await sleep(15000);
  await checkPlaying(p, `${pl.name}: joined with an outage gap right at the live edge`, { maxBehind: 45 });
  // DVR: seek back to 10 s before the gap and play across it
  {
    const target = on.seg * SEG - 10; // epoch seconds
    const r0 = await report(p), s0 = await state();
    await p.evaluate(`(() => { const v = document.getElementById('v'); v.currentTime = ${toPlayerTime(target, r0, s0)}; v.play(); })()`);
    await sleep(3000);
    const before = await report(p);
    const crossBy = Date.now() + (10 + (off.seg - on.seg) * SEG + 20) * 1000;
    let after = before, pos = 0;
    while (Date.now() < crossBy) { await sleep(2000); after = await report(p); pos = epochPos(after, await state()); if (pos > off.seg * SEG + 3) break; }
    const crossed = pos > off.seg * SEG + 3 && after.errors.length === 0;
    verdict(`${pl.name}: DVR seek back plays across the gap`, crossed, `seek to ${target} (gap ${on.seg * SEG}–${off.seg * SEG}, epoch s) → now at ${pos.toFixed(1)}; ${fmt(before)} … ${fmt(after)}, errors ${JSON.stringify(after.errors)}, warnings ${JSON.stringify(after.warnings)}`);
  }
  await p.close();
} });

try {
  console.log(`state: ${JSON.stringify(await state()).slice(0, 160)}…`);
  for (const c of cases) {
    if (mode !== 'all' && c.group !== mode) continue;
    if (only && !only.split("|").some((o) => c.name.includes(o))) continue;
    console.log(`\n== ${c.name}`);
    try { await within(c.run(), CASE_TIMEOUT, 'whole scenario'); }
    catch (e) {
      verdict(c.name, false, `UNVERIFIED — ${(e as Error).message}`);
      for (const p of [...pages]) await p.close();
      const st = await state().catch(() => null);
      if (st?.outage) await outageToggle(); // never leave an outage running for the next case
    }
  }
} finally {
  chrome.kill();
  await sleep(500);
  fs.rmSync(profile, { recursive: true, force: true });
}
console.log('\nSummary:\n' + results.join('\n'));
process.exit(fail ? 1 : 0);
