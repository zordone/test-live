// Port of the POC's scripts/verify.ts (the POC is in git history): manifests, segments, timing, audio, subtitles,
// status codes and every live control, checked over HTTP against one channel of a running engine. Expects a freshly
// started channel (no gaps yet).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AAC_FRAME, AUDIO_RATE } from '../../src/engine/constants.ts';
import { beepOnsetFrame } from '../../src/engine/audio.ts';
import { inspectMedia } from '../../src/engine/mp4.ts';
import { renditionsOf } from '../../src/shared/channel-preset.ts';
import type { Report } from './lib.ts';
import { channelApi, get, mpdTimes, sleep, text, type State } from './lib.ts';

export interface Binaries {
  ffmpeg: string;
  ffprobe: string;
}

export async function verifyChannel(base: string, id: string, bin: Binaries, report: Report): Promise<void> {
  const { ch, state, control, until } = channelApi(base, id);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `tl-verify-${id}-`));
  const ok = report.ok.bind(report);
  try {
    const s0 = await state();
    const d = s0.segmentDuration;
    const fps = s0.preset.frameRate;
    const W = s0.windowSegments;
    const vScale = d * 90000; // video ticks per segment
    const rends = renditionsOf(s0.preset).map((r) => r.id);
    const top = rends[0]!;
    const low = rends.at(-1)!;
    const programSegs = 900 / d;
    const edge = s0.liveEdge;
    report.info(
      `${s0.name}: ${d} s segments, ${fps} fps, window ${W} segments, renditions ${rends.join(' ')}; live edge #${edge}`,
    );

    // ---------- manifests
    const pl = await text(`${ch}/${top}.m3u8`);
    const seqs = [...pl.matchAll(new RegExp(`${top}/(\\d+)\\.m4s`, 'g'))].map((m) => Number(m[1]));
    ok(
      seqs.length === W && seqs.at(-1) === edge,
      `HLS ${top} playlist lists the whole window (${seqs.length} of ${W}) up to the live edge #${edge}`,
    );
    const master = await text(`${ch}/master.m3u8`);
    ok(
      rends.every((r) => master.includes(`${r}.m3u8`)) && /CODECS="avc1\.[0-9A-F]{6},mp4a\.40\.2"/.test(master),
      'HLS master lists every rendition with codec strings read from the output',
    );
    const mpd = await text(`${ch}/manifest.mpd`);
    ok(
      /type="dynamic"/.test(mpd) &&
        mpd.includes(`timeShiftBufferDepth="PT${W * d}S"`) &&
        mpd.includes(`minimumUpdatePeriod="PT${d}S"`),
      `MPD is dynamic, timeshift ${W * d} s, MUP = segment duration`,
    );
    ok(mpd.includes(`value="${base}/time"`), 'MPD UTCTiming http-xsdate points to /time of the requested host');
    ok(
      /<Label>English<\/Label>/.test(mpd) && /<Label>Magyar<\/Label>/.test(mpd),
      'MPD text AdaptationSets have a <Label>',
    );
    {
      const vt = mpdTimes(mpd).map((t) => t / vScale);
      ok(
        (mpd.match(/<Period/g) ?? []).length === 1 &&
          mpd.includes('media="$RepresentationID$/t$Time$.m4s"') &&
          (mpd.match(/<SegmentTimeline>/g) ?? []).length === 4,
        'MPD: one Period, SegmentTimeline + $Time$ on all 4 AdaptationSets',
      );
      ok(
        vt.length === W && vt.at(-1) === edge,
        `MPD video timeline lists ${vt.length} segments ending at the live edge`,
      );
      const at = mpdTimes(mpd, 'audio');
      ok(at.length === W, `MPD audio timeline lists ${at.length} segments`);
      const same = async (a: string, b: string) => (await get(a)).body.equals((await get(b)).body);
      ok(
        (await same(`${ch}/${top}/${edge}.m4s`, `${ch}/${top}/t${edge * vScale}.m4s`)) &&
          (await same(`${ch}/audio/${edge}.m4s`, `${ch}/audio/t${at.at(-1)}.m4s`)) &&
          (await same(`${ch}/sub_en/${edge}.m4s`, `${ch}/sub_en/t${edge * d * 1000}.m4s`)),
        'DASH $Time$ URLs return the same bytes as the HLS segment-number URLs (video, audio, subtitles)',
      );
      ok(
        (await get(`${ch}/${top}/t${edge * vScale + 1}.m4s`)).status === 404,
        '$Time$ that is not a segment start → 404',
      );
    }

    // ---------- programs: 15 min slots aligned to the epoch, also in the DVR history before start-up
    {
      const p = s0.program;
      ok(
        p.total === 900 && p.startSeg % programSegs === 0 && p.number === ((p.startSeg / programSegs) % 96) + 1,
        `current program ${p.number}: a 15:00 slot from #${p.startSeg} (epoch-aligned)`,
      );
      const old = s0.windowStart + 1;
      const expect = (Math.floor(old / programSegs) % 96) + 1;
      ok(
        (await text(`${ch}/sub_en/${old}.vtt`)).includes(`Program ${expect}`),
        `history segment #${old} (before start-up) belongs to slot Program ${expect}`,
      );
    }

    // ---------- init stability, timing and continuity, per rendition
    const inits: Record<string, Buffer> = {};
    const tfdts: Record<string, bigint[]> = {};
    for (const r of rends) {
      const a = (await get(`${ch}/${r}/init.mp4`)).body;
      const b = (await get(`${ch}/${r}/init.mp4`)).body;
      inits[r] = a;
      ok(a.equals(b) && a.length > 500, `${r} init segment stable (${a.length} bytes)`);
      const segs: Buffer[] = [];
      tfdts[r] = [];
      let good = true;
      for (const n of [edge - 2, edge - 1, edge]) {
        const g = await get(`${ch}/${r}/${n}.m4s`);
        segs.push(g.body);
        const info = inspectMedia(g.body);
        tfdts[r].push(info.tfdt);
        good &&=
          info.tfdt === BigInt(n * vScale) &&
          info.duration === vScale &&
          info.samples === d * fps &&
          info.seq === n + 1;
      }
      ok(good, `${r}: tfdt = N·${vScale}, ${d * fps} samples, duration ${vScale}, mfhd = N+1 (3 segments)`);
      const f = path.join(tmp, `${r}.mp4`);
      fs.writeFileSync(f, Buffer.concat([inits[r], ...segs]));
      const pts = execFileSync(bin.ffprobe, [
        '-v',
        'error',
        '-select_streams',
        'v',
        '-show_entries',
        'packet=pts',
        '-of',
        'csv=p=0',
        f,
      ])
        .toString()
        .trim()
        .split('\n')
        .map(Number);
      const steps = new Set(pts.slice(1).map((x, i) => x - pts[i]!));
      ok(
        pts.length === 3 * d * fps && steps.size === 1 && steps.has(90000 / fps),
        `${r}: ${pts.length} packets decode back to back, PTS step always ${90000 / fps}`,
      );
      const errs = execFileSync(bin.ffmpeg, ['-v', 'error', '-i', f, '-f', 'null', '-'], {
        stdio: ['ignore', 'pipe', 'pipe'],
      }).toString();
      ok(errs.trim() === '', `${r}: decodes without errors`);
    }
    ok(
      rends.every((r) => tfdts[r]!.every((t, i) => t === tfdts[top]![i])),
      'all renditions have identical tfdt per segment (aligned for ABR switches)',
    );

    // ---------- audio: contiguous, no edit list, silent without a program change
    const audioInit = (await get(`${ch}/audio/init.mp4`)).body;
    {
      const segs: Buffer[] = [];
      let prevEnd: bigint | null = null;
      let contiguous = true;
      for (const n of [edge - 2, edge - 1, edge]) {
        const b = (await get(`${ch}/audio/${n}.m4s`)).body;
        segs.push(b);
        const i = inspectMedia(b);
        if (prevEnd !== null && i.tfdt !== prevEnd) contiguous = false;
        prevEnd = i.tfdt + BigInt(i.duration);
      }
      ok(contiguous, 'audio segments are sample-contiguous (tfdt(N+1) = tfdt(N) + duration(N))');
      ok(!audioInit.includes(Buffer.from('edts')), 'audio init has no edit list (no priming offset)');
      const f = path.join(tmp, 'audio.mp4');
      fs.writeFileSync(f, Buffer.concat([audioInit, ...segs]));
      ok(
        execFileSync(bin.ffmpeg, ['-v', 'error', '-i', f, '-f', 'null', '-']).toString().trim() === '',
        'audio decodes without errors',
      );
      const programStartInRange = [edge - 2, edge - 1, edge].some((n) => n % programSegs === 0);
      if (!programStartInRange)
        ok(beepOnsets(bin, f, segs[0]!).length === 0, 'audio is silent without a program change (no beep)');
    }

    // ---------- subtitles
    {
      const vtt = await text(`${ch}/sub_hu/${edge}.vtt`);
      ok(
        /X-TIMESTAMP-MAP=MPEGTS:\d+,LOCAL:00:00:00.000/.test(vtt) && /\[HU\] \d\d:\d\d:\d\d · Program \d+/.test(vtt),
        'HLS WebVTT segment has X-TIMESTAMP-MAP and [HU] cues',
      );
      const init = (await get(`${ch}/sub_en/init.mp4`)).body;
      const seg = (await get(`${ch}/sub_en/${edge}.m4s`)).body;
      const info = inspectMedia(seg);
      const cues = [...seg.toString('utf8').matchAll(/\[EN\] \d\d:\d\d:\d\d · Program \d+/g)].map((m) => m[0]);
      ok(
        init.includes(Buffer.from('wvtt')) &&
          init.includes(Buffer.from('vttC')) &&
          info.samples === d &&
          info.duration === d * 1000 &&
          info.tfdt === BigInt(edge * d * 1000) &&
          cues.length === d,
        `DASH wvtt segment: ${d} cues of 1000 ms, tfdt = N·${d * 1000}, e.g. "${cues[0]}"`,
      );
    }

    // ---------- status codes
    ok(
      (await get(`${ch}/${top}/${s0.windowStart - 3}.m4s`)).status === 410,
      '410 Gone for a segment older than the time-shift window',
    );
    ok((await get(`${ch}/${top}/${s0.currentSeg + 3}.m4s`)).status === 404, '404 for a future segment');
    {
      const t0 = performance.now();
      const g = await get(`${ch}/${low}/${s0.windowStart + 2}.m4s`);
      ok(
        g.status === 200,
        `an old segment inside the window renders on demand (200, ${(performance.now() - t0).toFixed(0)} ms)`,
      );
    }

    // ---------- program change: first free boundary; color, subtitles, markers, beep
    {
      const before = await state();
      const e = await control('program-change');
      const ev = e.events?.[0];
      ok(
        e.status === 200 && !!ev && (ev.seg === before.nextBoundary || ev.seg === before.nextBoundary + 1),
        `program change scheduled at the first free boundary #${ev?.seg} (next boundary was #${before.nextBoundary})`,
      );
      const P = ev!.seg;
      await until((s) => s.liveEdge >= P + 1, `segment #${P + 1}`);
      const prevVtt = await text(`${ch}/sub_en/${P - 1}.vtt`);
      const vtt = await text(`${ch}/sub_en/${P}.vtt`);
      ok(
        vtt.includes(`Program ${ev!.program}`) && !prevVtt.includes(`Program ${ev!.program}`),
        `subtitles switch to Program ${ev!.program} exactly at #${P}`,
      );
      const c0 = await pixel(bin, ch, low, inits[low]!, P - 1, tmp);
      const c1 = await pixel(bin, ch, low, inits[low]!, P, tmp);
      ok(c0 !== c1, `background color changes at the program boundary (#${P - 1} rgb ${c0} → #${P} rgb ${c1})`);
      const ps = (await state()).program;
      ok(
        ps.number === ev!.program && ps.startSeg === P && ps.total === 900 && ps.nextChangeSeg === P + programSegs,
        `Program ${ps.number} runs 15:00 from #${P}, next auto change at #${ps.nextChangeSeg}`,
      );
      ok(
        (await text(`${ch}/${top}.m3u8`)).includes(`#EXT-X-DATERANGE:ID="program-${P}"`),
        'HLS playlist marks the program start with EXT-X-DATERANGE',
      );
      ok(
        (await text(`${ch}/manifest.mpd`)).includes(
          `<Event presentationTime="${P * d}" id="${P}">Program ${ev!.program}</Event>`,
        ),
        'MPD EventStream marks the program start',
      );
      const segs = await Promise.all([P - 1, P, P + 1].map(async (n) => (await get(`${ch}/audio/${n}.m4s`)).body));
      const f = path.join(tmp, 'beep.mp4');
      fs.writeFileSync(f, Buffer.concat([audioInit, ...segs]));
      const onsets = beepOnsets(bin, f, segs[0]!);
      const expected = (beepOnsetFrame(P, d) * AAC_FRAME) / AUDIO_RATE;
      const late = onsets.length === 1 ? (onsets[0]! - expected) * 1000 : NaN;
      ok(
        onsets.length === 1 && late >= 0 && late < 1,
        `one beep, ${((expected - P * d) * 1000).toFixed(1)} ms after the picture changes (onset ${late.toFixed(2)} ms from the expected frame)`,
      );
    }

    // ---------- outages at both alignments (n mod 4 = 0: audio ends exactly at the video boundary)
    await outageCycle(true);
    await outageCycle(false);

    async function outageCycle(aligned: boolean) {
      const label = aligned ? 'aligned outage (n mod 4 = 0)' : 'non-aligned outage (n mod 4 ≠ 0)';
      const s = await state();
      let at = s.nextBoundary + 1;
      while ((at % 4 === 0) !== aligned) at++;
      const on = await control('outage', at);
      ok(
        on.status === 200 && on.events?.[0]?.type === 'outageStart' && on.events[0].seg === at,
        `${label} scheduled at #${at}`,
      );
      await until((x) => x.currentSeg >= at + 2, `outage segment #${at + 2}`);
      const frozen = await state();
      ok(
        frozen.onAir === 'outage' && frozen.liveEdge === at - 1,
        `${label}: the live edge is frozen at #${at - 1} (stale playlist)`,
      );
      ok((await get(`${ch}/${top}/${at}.m4s`)).status === 404, `${label}: segments inside the outage are 404`);
      ok(
        mpdTimes(await text(`${ch}/manifest.mpd`)).at(-1)! / vScale === at - 1,
        `${label}: the MPD timeline stops at #${at - 1}`,
      );
      ok(
        (await control('program-change')).status === 409,
        `${label}: program change is rejected during the outage (409)`,
      );
      // Audio of the last segment before the gap ends at its first-frame boundary: exactly at the video end when aligned.
      const last = inspectMedia((await get(`${ch}/audio/${at - 1}.m4s`)).body);
      const overhangMs = ((Number(last.tfdt) + last.duration) / AUDIO_RATE - at * d) * 1000;
      ok(
        aligned ? overhangMs === 0 : overhangMs > 0,
        `${label}: audio overhangs the video end by ${overhangMs.toFixed(2)} ms`,
      );

      const off = await control('outage');
      const offSeg = off.events![0]!.seg;
      await until((x) => x.liveEdge >= offSeg, `segment #${offSeg}`);
      const pl2 = await text(`${ch}/${top}.m3u8`);
      const lines = pl2.split('\n');
      const iDisc = lines.findIndex(
        (l, i) => l === '#EXT-X-DISCONTINUITY' && lines.slice(i, i + 6).includes(`${top}/${offSeg}.m4s`),
      );
      const beforeDisc = lines
        .slice(0, iDisc)
        .filter((l) => l.endsWith('.m4s'))
        .at(-1);
      const listedMissing = [...pl2.matchAll(new RegExp(`${top}/(\\d+)\\.m4s`, 'g'))]
        .map((m) => Number(m[1]))
        .filter((n) => n >= at && n < offSeg).length;
      ok(
        iDisc > 0 &&
          beforeDisc === `${top}/${at - 1}.m4s` &&
          listedMissing === 0 &&
          /#EXT-X-DISCONTINUITY\n#EXT-X-PROGRAM-DATE-TIME/.test(pl2),
        `${label}: the playlist skips #${at}–#${offSeg - 1} and resumes at #${offSeg} with DISCONTINUITY + PROGRAM-DATE-TIME`,
      );
      const msnOf = (p: string, uri: string) =>
        Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(p)?.[1]) +
        p
          .split('\n')
          .filter((l) => l.endsWith('.m4s'))
          .indexOf(uri);
      const m1 = msnOf(pl2, `${top}/${offSeg}.m4s`);
      await sleep(d * 1000 + 500);
      const m2 = msnOf(await text(`${ch}/${top}.m3u8`), `${top}/${offSeg}.m4s`);
      ok(m1 === m2 && m1 > 0, `${label}: media sequence number of #${offSeg} is stable across reloads (${m1} → ${m2})`);
      const mpdAfter = await text(`${ch}/manifest.mpd`);
      const vt = mpdTimes(mpdAfter).map((t) => t / vScale);
      const jump = vt.indexOf(at - 1) + 1; // the window may also hold an earlier gap
      ok(
        (mpdAfter.match(/<Period/g) ?? []).length === 1 &&
          vt.filter((n) => n >= at && n < offSeg).length === 0 &&
          vt[jump - 1] === at - 1 &&
          vt[jump] === offSeg,
        `${label}: the MPD has one Period whose timeline jumps #${at - 1} → #${offSeg}`,
      );
      ok(mpdTimes(mpdAfter, 'audio').length === vt.length, `${label}: the audio timeline has the same gap`);
    }

    // ---------- end + go live (with the state machine guarding the order)
    {
      const end = await control('end');
      const endSeg = end.events![0]!.seg;
      ok(end.status === 200 && end.state.status === 'ended', `end scheduled at #${endSeg}`);
      const rejected = await control('outage');
      ok(
        rejected.status === 409 && /has ended/.test(rejected.error ?? ''),
        `an outage is rejected while ended (POC bug): "${rejected.error}"`,
      );
      await until((x) => x.currentSeg >= endSeg + 1, `segment #${endSeg + 1}`);
      const pl3 = await text(`${ch}/${top}.m3u8`);
      const mpd3 = await text(`${ch}/manifest.mpd`);
      ok(pl3.trim().endsWith('#EXT-X-ENDLIST'), 'after End the HLS playlist ends with EXT-X-ENDLIST');
      ok(
        /mediaPresentationDuration=/.test(mpd3) && !/minimumUpdatePeriod/.test(mpd3),
        'after End the MPD is final (mediaPresentationDuration, no minimumUpdatePeriod)',
      );
      ok((await state()).allowedActions.join() === 'goLive', 'only Go live is allowed while ended');
      const live = await control('go-live');
      const liveSeg = live.events![0]!.seg;
      await until((x) => x.liveEdge >= liveSeg, `segment #${liveSeg}`);
      const pl4 = await text(`${ch}/${top}.m3u8`);
      ok(
        !pl4.includes('#EXT-X-ENDLIST') &&
          pl4.includes(`${top}/${liveSeg}.m4s`) &&
          pl4.includes(`ID="program-${liveSeg}"`),
        `Go live: the playlist continues at #${liveSeg} with a new program, without ENDLIST`,
      );
      ok((await get(`${ch}/${top}/${liveSeg}.m4s`)).status === 200, `Go live is not dark: #${liveSeg} plays (200)`);
    }

    const final: State = await state();
    report.info(`done; events: ${final.events.map((e) => `${e.type}@${e.seg}`).join(' ')}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Decodes audio (mono s16) and returns beep onsets in seconds since the epoch. */
function beepOnsets(bin: Binaries, file: string, firstSegment: Buffer): number[] {
  const pcm = execFileSync(bin.ffmpeg, ['-v', 'error', '-i', file, '-ac', '1', '-f', 's16le', '-'], {
    maxBuffer: 64 << 20,
  });
  const t0 = Number(inspectMedia(firstSegment).tfdt) / AUDIO_RATE;
  const onsets: number[] = [];
  let quiet = Infinity;
  for (let i = 0; i < pcm.length / 2; i++) {
    const loud = Math.abs(pcm.readInt16LE(i * 2)) > 100;
    if (loud && quiet > 4800) onsets.push(t0 + i / AUDIO_RATE);
    quiet = loud ? 0 : quiet + 1;
  }
  return onsets;
}

/** The color of the center of the first frame of a segment (hex rgb). */
async function pixel(
  bin: Binaries,
  ch: string,
  rendition: string,
  init: Buffer,
  n: number,
  tmp: string,
): Promise<string> {
  const f = path.join(tmp, `px-${n}.mp4`);
  fs.writeFileSync(f, Buffer.concat([init, (await get(`${ch}/${rendition}/${n}.m4s`)).body]));
  return execFileSync(bin.ffmpeg, [
    '-v',
    'error',
    '-i',
    f,
    '-frames:v',
    '1',
    '-vf',
    'crop=4:4:(iw-4)/2:(ih-4)/2,scale=1:1',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-',
  ]).toString('hex');
}
