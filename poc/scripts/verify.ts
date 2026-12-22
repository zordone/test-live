// Automated checks against a running POC server (yarn start in another terminal).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspectMedia } from '../src/mp4.ts';

const BASE = process.env.BASE ?? 'http://127.0.0.1:8080';
const CH = `${BASE}/ch/default`;
const FFPROBE = process.env.FFPROBE_PATH ?? '/Users/zord/Development/ffmpeg/ffprobe';
const FFMPEG = process.env.FFMPEG_PATH ?? '/Users/zord/Development/ffmpeg/ffmpeg';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-verify-'));
let failures = 0;
const ok = (cond: boolean, msg: string) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) failures++; };

async function get(url: string): Promise<{ status: number; body: Buffer; headers: Headers }> {
  const r = await fetch(url);
  return { status: r.status, body: Buffer.from(await r.arrayBuffer()), headers: r.headers };
}
const text = async (u: string) => (await get(u)).body.toString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Expand the first SegmentTimeline of an AdaptationSet (by contentType) into segment start times. */
function mpdTimes(mpd: string, contentType = 'video'): number[] {
  const as = mpd.split('<AdaptationSet').find((x) => x.includes(`contentType="${contentType}"`)) ?? '';
  const tl = /<SegmentTimeline>(.*?)<\/SegmentTimeline>/.exec(as)?.[1] ?? '';
  const out: number[] = [];
  let t = 0;
  for (const m of tl.matchAll(/<S( t="(\d+)")? d="(\d+)"( r="(\d+)")?\/>/g)) {
    if (m[2]) t = Number(m[2]);
    for (let i = 0; i <= Number(m[5] ?? 0); i++) { out.push(t); t += Number(m[3]); }
  }
  return out;
}

const state = async () => JSON.parse(await text(`${BASE}/api/state`));
let s = await state();
const edge: number = s.liveEdge;
console.log(`live edge #${edge}, window from #${s.windowStart}, program ${s.program.number}`);

// --- manifests
const pl = await text(`${CH}/720p.m3u8`);
const seqs = [...pl.matchAll(/720p\/(\d+)\.m4s/g)].map((m) => Number(m[1]));
ok(seqs.length === 300, `HLS 720p playlist lists 300 segments (30 min DVR) — got ${seqs.length}`);
ok(seqs.at(-1) === edge, `last listed segment == live edge (${seqs.at(-1)} vs ${edge})`);
const mpd = await text(`${CH}/manifest.mpd`);
ok(/type="dynamic"/.test(mpd) && /timeShiftBufferDepth="PT1800S"/.test(mpd) && /minimumUpdatePeriod="PT6S"/.test(mpd), 'MPD is dynamic, 30 min timeshift, MUP = segment duration');
ok(/http-xsdate:2014" value="http:\/\/[^"]+\/time"/.test(mpd), 'MPD has UTCTiming http-xsdate → /time');
{
  const vt = mpdTimes(mpd).map((t) => t / 540000);
  ok((mpd.match(/<Period/g) ?? []).length === 1 && /media="\$RepresentationID\$\/t\$Time\$\.m4s"/.test(mpd) && (mpd.match(/<SegmentTimeline>/g) ?? []).length === 4,
    'MPD: one Period, SegmentTemplate + SegmentTimeline with $Time$ addressing for all 4 adaptation sets');
  ok(vt.length === 300 && vt.at(-1) === edge, `MPD video timeline lists 300 segments ending at the live edge (#${vt[0]}…#${vt.at(-1)})`);
  const at = mpdTimes(mpd, 'audio');
  ok(at.length === 300, `MPD audio timeline lists 300 segments (${at.length})`);
  const same = async (a: string, b: string) => (await get(a)).body.equals((await get(b)).body);
  const audioT = at.at(-1)!;
  ok(await same(`${CH}/720p/${edge}.m4s`, `${CH}/720p/t${edge * 540000}.m4s`) && await same(`${CH}/audio/${edge}.m4s`, `${CH}/audio/t${audioT}.m4s`) && await same(`${CH}/sub_en/${edge}.m4s`, `${CH}/sub_en/t${edge * 6000}.m4s`),
    `DASH $Time$ URLs are aliases of the HLS segment-number URLs (same bytes for video, audio t=${audioT}, subtitles)`);
  ok((await get(`${CH}/720p/t${edge * 540000 + 1}.m4s`)).status === 404, '$Time$ that is not a segment start → 404');
}

// --- programs: fixed 15 min slots aligned to the epoch, also in the DVR history before start-up
{
  const p = s.program;
  ok(p.total === 900 && p.startSeg % 150 === 0 && p.number === ((p.startSeg / 150) % 96) + 1, `current program ${p.number}: 15:00 slot from #${p.startSeg} (epoch-aligned)`);
  const old = s.windowStart + 2;
  const vttOld = await text(`${CH}/sub_en/${old}.vtt`);
  const expect = (Math.floor(old / 150) % 96) + 1;
  ok(vttOld.includes(`Program ${expect}`), `history segment #${old} (before start-up) belongs to 15 min slot Program ${expect}`);
}

// --- init stability + continuity across consecutive segments, same for both renditions
const inits: Record<string, Buffer> = {};
for (const r of ['720p', '360p']) {
  const a = (await get(`${CH}/${r}/init.mp4`)).body;
  const b = (await get(`${CH}/${r}/init.mp4`)).body;
  inits[r] = a;
  ok(a.equals(b) && a.length > 500, `${r} init segment stable (${a.length} bytes)`);
}
const tfdts: Record<string, bigint[]> = { '720p': [], '360p': [] };
for (const r of ['720p', '360p']) {
  const segs: Buffer[] = [];
  for (const n of [edge - 2, edge - 1, edge]) {
    const t0 = performance.now();
    const g = await get(`${CH}/${r}/${n}.m4s`);
    console.log(`      ${r} #${n}: ${g.status}, ${g.body.length} bytes, fetched in ${(performance.now() - t0).toFixed(0)} ms (render ${g.headers.get('x-render-ms')} ms)`);
    segs.push(g.body);
    const info = inspectMedia(g.body);
    tfdts[r].push(info.tfdt);
    ok(info.tfdt === BigInt(n) * 540000n && info.duration === 540000 && info.samples === 180, `${r} #${n} tfdt=${info.tfdt} (= N·540000), 180 samples, duration 540000`);
  }
  // decode init + 3 segments as one stream: timestamps must be continuous
  const f = path.join(TMP, `${r}.mp4`);
  fs.writeFileSync(f, Buffer.concat([inits[r], ...segs]));
  const pts = execFileSync(FFPROBE, ['-v', 'error', '-select_streams', 'v', '-show_entries', 'packet=pts', '-of', 'csv=p=0', f]).toString().trim().split('\n').map(Number);
  const steps = new Set(pts.slice(1).map((p, i) => p - pts[i]));
  ok(pts.length === 540 && steps.size === 1 && steps.has(3000), `${r}: 540 packets decoded back to back, PTS step always 3000 (1/30 s)`);
  const frames = execFileSync(FFMPEG, ['-v', 'error', '-i', f, '-f', 'null', '-'], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  ok(frames.trim() === '', `${r}: decodes without errors`);
}
ok(tfdts['720p'].every((t, i) => t === tfdts['360p'][i]), 'both renditions have identical tfdt per segment (aligned for ABR switches)');

// --- audio continuity
{
  const init = (await get(`${CH}/audio/init.mp4`)).body;
  const segs: Buffer[] = [];
  let prevEnd: bigint | null = null, contiguous = true;
  for (const n of [edge - 2, edge - 1, edge]) {
    const b = (await get(`${CH}/audio/${n}.m4s`)).body; segs.push(b);
    const i = inspectMedia(b);
    if (prevEnd !== null && i.tfdt !== prevEnd) contiguous = false;
    prevEnd = i.tfdt + BigInt(i.duration);
  }
  ok(contiguous, 'audio segments are sample-contiguous (tfdt(N+1) = tfdt(N) + duration(N))');
  ok(!init.includes(Buffer.from('edts')), 'audio init has no edit list (no priming offset)');
  const f = path.join(TMP, 'audio.mp4'); fs.writeFileSync(f, Buffer.concat([init, ...segs]));
  const err = execFileSync(FFMPEG, ['-v', 'error', '-i', f, '-f', 'null', '-']).toString();
  ok(err.trim() === '', 'audio decodes without errors');
  // beep positions: decode to raw PCM, find onsets; they must sit on wall-clock multiples of 4 s
  const pcm = execFileSync(FFMPEG, ['-v', 'error', '-i', f, '-ac', '1', '-f', 's16le', '-'], { maxBuffer: 64 << 20 });
  const firstT = Number(inspectMedia(segs[0]).tfdt) / 48000; // seconds since epoch
  const onsets: number[] = [];
  let quiet = 0;
  for (let i = 0; i < pcm.length / 2; i++) {
    const v = Math.abs(pcm.readInt16LE(i * 2));
    if (v > 2000 && quiet > 4800) onsets.push(firstT + i / 48000);
    quiet = v > 2000 ? 0 : quiet + 1;
  }
  const offsets = onsets.map((t) => ((t % 4) + 4) % 4).map((o) => (o > 2 ? o - 4 : o));
  ok(onsets.length >= 3 && offsets.every((o) => Math.abs(o) < 0.003), `beeps land on 4 s wall-clock marks (offsets ms: ${offsets.map((o) => (o * 1000).toFixed(1)).join(', ')})`);
}

// --- subtitles
{
  const vtt = await text(`${CH}/sub_hu/${edge}.vtt`);
  ok(/X-TIMESTAMP-MAP=MPEGTS:\d+,LOCAL:00:00:00.000/.test(vtt) && /\[HU\] \d\d:\d\d:\d\d · Program \d+/.test(vtt), 'HLS WebVTT segment has X-TIMESTAMP-MAP and [HU] cues');
  const init = (await get(`${CH}/sub_en/init.mp4`)).body;
  const seg = (await get(`${CH}/sub_en/${edge}.m4s`)).body;
  const f = path.join(TMP, 'wvtt.mp4'); fs.writeFileSync(f, Buffer.concat([init, seg]));
  // ffmpeg cannot demux 'wvtt' (it shows up as an unsupported data stream), so parse the samples ourselves.
  const info = inspectMedia(seg);
  const cues = [...seg.toString('utf8').matchAll(/\[EN\] \d\d:\d\d:\d\d · Program \d+/g)].map((m) => m[0]);
  ok(init.includes(Buffer.from('wvtt')) && init.includes(Buffer.from('vttC')) && info.samples === 6 && info.duration === 6000 && info.tfdt === BigInt(edge) * 6000n && cues.length === 6,
    `DASH wvtt segment: 6 vttc samples x 1000 ms, tfdt = N*6000, cues e.g. "${cues[0]}" (player check still needed)`);
}

// --- status codes
ok((await get(`${CH}/720p/${s.windowStart - 5}.m4s`)).status === 410, '410 Gone for a segment older than the time-shift window');
ok((await get(`${CH}/720p/${s.currentSeg + 3}.m4s`)).status === 404, '404 for a future segment');
ok((await get(`${CH}/720p/${s.windowStart + 2}.m4s`)).status === 200, 'old segment inside the DVR window renders on demand (200)');

// --- program change applies at the next unserved boundary, and changes background colour + text
{
  const before = await state();
  const r = await fetch(`${BASE}/api/program-change`, { method: 'POST' });
  const e = await r.json();
  ok(e.seg === Math.max(before.maxCommitted + 1, before.currentSeg + 1) || e.seg === Math.max(before.maxCommitted + 1, before.currentSeg + 2), `program change scheduled at first free boundary #${e.seg} (committed #${before.maxCommitted}, current #${before.currentSeg})`);
  // wait until that segment is complete, then check text + colour
  while ((await state()).liveEdge < e.seg) await sleep(1000);
  const prevVtt = await text(`${CH}/sub_en/${e.seg - 1}.vtt`);
  const vtt = await text(`${CH}/sub_en/${e.seg}.vtt`);
  ok(vtt.includes(`Program ${e.program}`) && !prevVtt.includes(`Program ${e.program}`), `subtitles switch to Program ${e.program} exactly at #${e.seg}`);
  const px = async (n: number) => {
    const f = path.join(TMP, `px${n}.mp4`);
    fs.writeFileSync(f, Buffer.concat([inits['360p'], (await get(`${CH}/360p/${n}.m4s`)).body]));
    return execFileSync(FFMPEG, ['-v', 'error', '-i', f, '-frames:v', '1', '-vf', 'crop=2:2:320:180,scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']).toString('hex');
  };
  const c0 = await px(e.seg - 1), c1 = await px(e.seg);
  ok(c0 !== c1, `background colour changes at the program boundary (#${e.seg - 1} rgb ${c0} → #${e.seg} rgb ${c1})`);
  const ps = (await state()).program;
  ok(ps.number === e.program && ps.startSeg === e.seg && ps.total === 900 && ps.nextChangeSeg === e.seg + 150, `after a manual change Program ${ps.number} runs 15:00 from #${e.seg}, next auto change at #${ps.nextChangeSeg}`);
}

// --- outage toggle: playlist freezes, then a GAP appears
{
  const on = await (await fetch(`${BASE}/api/outage`, { method: 'POST' })).json();
  while ((await state()).currentSeg < on.seg + 2) await sleep(1000);
  const frozen = await state();
  ok(frozen.outage && frozen.liveEdge === on.seg - 1, `during outage the live edge is frozen at #${on.seg - 1} (stale playlist)`);
  ok((await get(`${CH}/720p/${on.seg}.m4s`)).status === 404, 'segments inside the outage are 404');
  const mpdDuring = mpdTimes(await text(`${CH}/manifest.mpd`)).map((t) => t / 540000);
  ok(mpdDuring.at(-1) === on.seg - 1, `during outage the MPD timeline stops at #${on.seg - 1} (no S entries for missing segments)`);
  const off = await (await fetch(`${BASE}/api/outage`, { method: 'POST' })).json();
  while ((await state()).liveEdge < off.seg) await sleep(1000);
  const pl2 = await text(`${CH}/720p.m3u8`);
  if (process.env.HLS_GAPS === 'gap') { // must match the server's HLS_GAPS
    const gaps = (pl2.match(/#EXT-X-GAP/g) ?? []).length;
    ok(gaps === off.seg - on.seg, `after the outage the playlist shows ${off.seg - on.seg} EXT-X-GAP segments (found ${gaps}) and resumes at #${off.seg}`);
  } else {
    const lines = pl2.split('\n');
    const iDisc = lines.findIndex((l, i) => l === '#EXT-X-DISCONTINUITY' && lines.slice(i, i + 4).some((x) => x === `720p/${off.seg}.m4s`));
    const before = lines.slice(0, iDisc).filter((l) => l.endsWith('.m4s')).at(-1);
    const listedMissing = [...pl2.matchAll(/720p\/(\d+)\.m4s/g)].map((m) => Number(m[1])).filter((n) => n >= on.seg && n < off.seg).length;
    ok(iDisc > 0 && before === `720p/${on.seg - 1}.m4s` && listedMissing === 0 && !pl2.includes('#EXT-X-GAP') && /#EXT-X-DISCONTINUITY\n#EXT-X-PROGRAM-DATE-TIME/.test(pl2),
      `after the outage the playlist skips #${on.seg}–#${off.seg - 1} and resumes at #${off.seg} with EXT-X-DISCONTINUITY + PROGRAM-DATE-TIME`);
    const msnOf = (pl: string, uri: string) => Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(pl)?.[1]) + pl.split('\n').filter((l) => l.endsWith('.m4s')).indexOf(uri);
    const m1 = msnOf(pl2, `720p/${off.seg}.m4s`);
    await sleep(7000);
    const pl2b = await text(`${CH}/720p.m3u8`);
    const m2 = msnOf(pl2b, `720p/${off.seg}.m4s`);
    ok(m1 === m2 && m1 > 0, `media sequence number of #${off.seg} is stable across reloads (${m1} → ${m2}) though missing segments are not listed`);
  }
  const mpdAfter = await text(`${CH}/manifest.mpd`);
  const vt = mpdTimes(mpdAfter).map((t) => t / 540000);
  const missing = vt.filter((n) => n >= on.seg && n < off.seg).length;
  const jump = vt.findIndex((n, i) => i > 0 && n !== vt[i - 1] + 1);
  ok((mpdAfter.match(/<Period/g) ?? []).length === 1 && missing === 0 && jump > 0 && vt[jump - 1] === on.seg - 1 && vt[jump] === off.seg,
    `after the outage the MPD has one Period whose timeline jumps #${on.seg - 1} → #${off.seg} (gap of ${off.seg - on.seg} segments, S@t on resume)`);
  const at = mpdTimes(mpdAfter, 'audio');
  ok(at.length === vt.length, `audio timeline has the same gap (${at.length} vs ${vt.length} segments)`);
}

// --- end + go live
{
  const end = await (await fetch(`${BASE}/api/end`, { method: 'POST' })).json();
  while ((await state()).currentSeg < end.seg + 1) await sleep(1000);
  const pl3 = await text(`${CH}/720p.m3u8`);
  const mpd3 = await text(`${CH}/manifest.mpd`);
  ok(pl3.trim().endsWith('#EXT-X-ENDLIST'), 'after End the HLS playlist ends with EXT-X-ENDLIST');
  ok(/mediaPresentationDuration=/.test(mpd3) && !/minimumUpdatePeriod/.test(mpd3), 'after End the MPD has mediaPresentationDuration and no minimumUpdatePeriod');
  const live = await (await fetch(`${BASE}/api/go-live`, { method: 'POST' })).json();
  while ((await state()).liveEdge < live.seg) await sleep(1000);
  const pl4 = await text(`${CH}/720p.m3u8`);
  ok(!pl4.includes('#EXT-X-ENDLIST') && pl4.includes(`720p/${live.seg}.m4s`), `Go live again: playlist continues at #${live.seg} without ENDLIST`);
}

const st = JSON.parse(await text(`${BASE}/api/stats`));
console.log('render stats:', JSON.stringify(st));
fs.rmSync(TMP, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
process.exit(failures ? 1 : 0);
