// Plays the POC stream in headless Chrome (already installed locally) with hls.js and Shaka, via the DevTools protocol.
// Usage: node scripts/browser-check.ts   (server must be running; players load from the jsDelivr CDN)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9333;
const BASE = process.env.BASE ?? 'http://127.0.0.1:8080';
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-chrome-'));
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function cdpTarget(url: string) {
  for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${PORT}/json/version`); break; } catch { await sleep(200); } }
  const t = await (await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0;
  const pending = new Map<number, (v: any) => void>();
  ws.addEventListener('message', (m) => { const d = JSON.parse(String(m.data)); if (d.id && pending.has(d.id)) { pending.get(d.id)!(d); pending.delete(d.id); } });
  const send = (method: string, params: object = {}) => new Promise<any>((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = async (expr: string) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
  return { evaluate, close: async () => { ws.close(); await fetch(`http://127.0.0.1:${PORT}/json/close/${t.id}`); } };
}

const cases: { name: string; q: string; outage?: boolean }[] = [
  { name: 'hls.js + HLS', q: 'fmt=hls&lib=hlsjs&sub=hu' },
  { name: 'Shaka + DASH', q: 'fmt=dash&lib=shaka&sub=en' },
  { name: 'Shaka + HLS', q: 'fmt=hls&lib=shaka&sub=hu' },
  ...(process.env.OUTAGE === 'dash' ? [{ name: 'Shaka + DASH through a 20 s outage', q: 'fmt=dash&lib=shaka', outage: true }] : process.env.OUTAGE ? [
    { name: 'hls.js + HLS through a 20 s outage', q: 'fmt=hls&lib=hlsjs', outage: true },
    { name: 'Shaka + DASH through a 20 s outage', q: 'fmt=dash&lib=shaka', outage: true },
  ] : []),
];
let fail = 0;
try {
  for (const c of (process.env.OUTAGE === 'dash' ? cases.slice(3) : cases)) {
    const page = await cdpTarget(`${BASE}/player.html?${c.q}&autoplay=1`);
    await sleep(15000);
    if (c.outage) {
      await fetch(`${BASE}/api/outage`, { method: 'POST' });
      await sleep(20000);
      const mid = await page.evaluate('window.__report()');
      console.log(`      during outage: t=${mid.currentTime.toFixed(1)} behind live ${mid.behindLive?.toFixed(1)} log ${JSON.stringify(mid.log.slice(0, 3))}`);
      await fetch(`${BASE}/api/outage`, { method: 'POST' });
      await sleep(30000);
    }
    const a = await page.evaluate('window.__report()');
    await sleep(6000);
    const b = await page.evaluate('window.__report()');
    const playing = b && a && b.currentTime > a.currentTime + 4;
    const cueOk = c.outage ? true : b?.activeCues?.some((t: string) => /\[(EN|HU)\] \d\d:\d\d:\d\d · Program \d+/.test(t));
    const good = playing && b.errors.length === 0 && b.videoHeight > 0;
    if (!good || !cueOk) fail++;
    console.log(`${good ? 'PASS' : 'FAIL'}  ${c.name}: t ${a?.currentTime?.toFixed(1)} → ${b?.currentTime?.toFixed(1)} s, ${b?.videoHeight}p, ${b?.behindLive?.toFixed(1)} s behind live, seekable ${b?.seekable?.map((x: number) => x.toFixed(0)).join('–')}, errors ${JSON.stringify(b?.errors)}`);
    console.log(`${cueOk ? 'PASS' : 'FAIL'}  ${c.name} subtitles: tracks ${JSON.stringify(b?.textTracks)}, active cue ${JSON.stringify(b?.activeCues)}`);
    if (!good || !cueOk) console.log('      log:', JSON.stringify(b?.log));
    await page.close();
  }
} finally {
  chrome.kill();
  await sleep(500);
  fs.rmSync(profile, { recursive: true, force: true });
}
process.exit(fail ? 1 : 0);
