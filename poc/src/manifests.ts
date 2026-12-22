// HLS and DASH manifests generated from the timeline. The same CMAF segments serve both.
import { AAC_FRAME, AUDIO_RATE, channel, epochMs, windowSeconds } from './config.ts';
import { audioFrameRange } from './render.ts';
import type { Timeline } from './timeline.ts';

const iso = (ms: number) => new Date(ms).toISOString();

export function hlsMaster(codecs: Record<string, string>) {
  const out = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-INDEPENDENT-SEGMENTS',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Audio",LANGUAGE="und",DEFAULT=YES,AUTOSELECT=YES,CHANNELS="2",URI="audio.m3u8"'];
  for (const s of channel.subtitleLangs) out.push(`#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="${s.name}",LANGUAGE="${s.code}",DEFAULT=NO,AUTOSELECT=NO,FORCED=NO,URI="sub_${s.code}.m3u8"`);
  for (const r of channel.renditions) {
    out.push(`#EXT-X-STREAM-INF:BANDWIDTH=${r.bitrate + 140000},RESOLUTION=${r.width}x${r.height},FRAME-RATE=${channel.fps.toFixed(3)},CODECS="${codecs[r.id]},mp4a.40.2",AUDIO="aud",SUBTITLES="subs"`, `${r.id}.m3u8`);
  }
  return out.join('\n') + '\n';
}

type Kind = { kind: 'video'; id: string } | { kind: 'audio' } | { kind: 'sub'; code: string };

/**
 * How missing segments (outage, end → go live) appear in HLS media playlists:
 *  - 'discontinuity' (default): they are left out; the next segment gets EXT-X-DISCONTINUITY + PROGRAM-DATE-TIME.
 *    The classic origin behaviour for encoder loss; supported by every player. Media sequence numbers stay consecutive
 *    (msn = N − missing segments before N), so they are stable across reloads.
 *  - 'gap': they stay listed with EXT-X-GAP, so numbering and timing are continuous (newer, RFC 8216bis).
 * Select with HLS_GAPS=gap.
 */
export const HLS_GAPS: 'discontinuity' | 'gap' = process.env.HLS_GAPS === 'gap' ? 'gap' : 'discontinuity';

/** Media playlist. Segment URIs always use the timeline segment number N (shared with DASH). */
export function hlsMedia(tl: Timeline, k: Kind, now = Date.now()) {
  const edge = tl.liveEdge(now);
  let first = Math.max(tl.windowStart(now), 0);
  const skip = HLS_GAPS === 'discontinuity';
  if (skip) while (first <= edge && !tl.exists(first)) first++;
  const msn = skip ? first - tl.missingBefore(first) : first;
  const out = ['#EXTM3U', '#EXT-X-VERSION:7', `#EXT-X-TARGETDURATION:${channel.segDur}`, `#EXT-X-MEDIA-SEQUENCE:${msn}`];
  if (skip) out.push(`#EXT-X-DISCONTINUITY-SEQUENCE:${tl.gapsBefore(first)}`);
  if (k.kind === 'video') out.push(`#EXT-X-MAP:URI="${k.id}/init.mp4"`);
  if (k.kind === 'audio') out.push('#EXT-X-MAP:URI="audio/init.mp4"');
  let lastWasGap = false, prev = first - 1;
  for (let n = first; n <= edge; n++) {
    const exists = tl.exists(n);
    if (skip && !exists) continue;
    let dur = channel.segDur, startMs = tl.segStartMs(n);
    if (k.kind === 'audio') { const r = audioFrameRange(n); dur = (r.count * AAC_FRAME) / AUDIO_RATE; startMs = epochMs + (r.first * AAC_FRAME * 1000) / AUDIO_RATE; }
    const jumped = skip && n !== prev + 1;
    if (jumped) out.push('#EXT-X-DISCONTINUITY');
    if (n === first || lastWasGap || jumped) out.push(`#EXT-X-PROGRAM-DATE-TIME:${iso(startMs)}`);
    const prog = tl.program(n);
    if (exists && n > first && prog.startSeg === n) {
      out.push(`#EXT-X-DATERANGE:ID="program-${prog.number}",CLASS="com.example.program",START-DATE="${iso(tl.segStartMs(n))}",X-PROGRAM="Program ${prog.number}"`);
    }
    if (!exists) out.push('#EXT-X-GAP');
    out.push(`#EXTINF:${dur.toFixed(5)},`);
    out.push(k.kind === 'video' ? `${k.id}/${n}.m4s` : k.kind === 'audio' ? `audio/${n}.m4s` : `sub_${k.code}/${n}.vtt`);
    lastWasGap = !exists; prev = n;
  }
  if (tl.isEnded(now)) out.push('#EXT-X-ENDLIST');
  return out.join('\n') + '\n';
}

const dur = (s: number) => `PT${s}S`;

/**
 * Which DASH layout to use for gaps (outage, end → go live). Both list segments explicitly with SegmentTimeline,
 * so players only request segments that exist (the fix for Shaka's mid-outage stall):
 *  - 'timeline' (default): ONE Period, `$Time$` addressing; a gap is simply a jump in `t` between S entries.
 *    This is what typical live packagers emit for encoder outages (e.g. SegmentTimeline + $Time$ origins).
 *  - 'periods': a new Period after each completed gap, `$Number$` addressing inside each Period.
 * Select with DASH_GAPS=periods.
 */
export const DASH_GAPS: 'timeline' | 'periods' = process.env.DASH_GAPS === 'periods' ? 'periods' : 'timeline';

/** Existing segments currently in the window, as contiguous runs [a, b] (inclusive). */
function runs(tl: Timeline, now: number) {
  const edge = tl.liveEdge(now);
  const out: { a: number; b: number }[] = [];
  for (let n = Math.max(tl.windowStart(now), 0); n <= edge; n++) {
    if (!tl.exists(n)) continue;
    const last = out.at(-1);
    if (last && last.b === n - 1) last.b = n; else out.push({ a: n, b: n });
  }
  return out;
}

/** S entries for one track over the given segment runs; `t` only where the timeline is not contiguous. */
function timeline(rs: { a: number; b: number }[], span: (n: number) => { t: number; d: number }) {
  const S: { t: number; d: number; r: number; withT: boolean }[] = [];
  let expected = -1;
  for (const { a, b } of rs) for (let n = a; n <= b; n++) {
    const { t, d } = span(n);
    const last = S.at(-1);
    if (last && t === expected && d === last.d) last.r++;
    else S.push({ t, d, r: 0, withT: t !== expected });
    expected = t + d;
  }
  return '<SegmentTimeline>' + S.map((e) => `<S${e.withT ? ` t="${e.t}"` : ''} d="${e.d}"${e.r ? ` r="${e.r}"` : ''}/>`).join('') + '</SegmentTimeline>';
}

const videoSpan = (n: number) => ({ t: n * channel.segDur * 90000, d: channel.segDur * 90000 });
const audioSpan = (n: number) => { const r = audioFrameRange(n); return { t: r.first * AAC_FRAME, d: r.count * AAC_FRAME }; };
const textSpan = (n: number) => ({ t: n * channel.segDur * 1000, d: channel.segDur * 1000 });

/**
 * Dynamic MPD with an explicit SegmentTimeline: the MPD lists exactly the segments that exist, like the HLS playlist.
 * During an outage the timeline simply stops growing (stale MPD); after it, entries resume with a time gap.
 * End = keep type dynamic (so Go live can continue on the same URL), drop minimumUpdatePeriod, add mediaPresentationDuration.
 */
export function dashMpd(tl: Timeline, codecs: Record<string, string>, timeUrl: string, now = Date.now()) {
  const ended = tl.isEnded(now);
  const edge = tl.liveEdge(now);
  const attrs = [
    'xmlns="urn:mpeg:dash:schema:mpd:2011"', 'profiles="urn:mpeg:dash:profile:isoff-live:2011,urn:mpeg:dash:profile:cmaf:2019"',
    'type="dynamic"', `availabilityStartTime="${iso(epochMs)}"`, `publishTime="${iso(now)}"`,
    `timeShiftBufferDepth="${dur(windowSeconds())}"`, 'minBufferTime="PT4S"', `suggestedPresentationDelay="${dur(channel.segDur * 3)}"`,
    ended ? `mediaPresentationDuration="${dur((edge + 1) * channel.segDur)}"` : `minimumUpdatePeriod="${dur(channel.segDur)}"`,
  ];
  const rs = runs(tl, now);
  let periods: string;
  if (DASH_GAPS === 'timeline') {
    periods = period('p0', 0, null, rs, 'time', codecs);
  } else {
    // one Period per contiguous run; the last one stays open
    const list = rs.length ? rs : [{ a: Math.max(edge, 0), b: Math.max(edge, 0) - 1 }];
    periods = list.map((r, i) => period(`p${r.a}`, r.a, i < list.length - 1 ? list[i + 1].a - r.a : null, [r], 'number', codecs)).join('\n');
  }
  return `<?xml version="1.0" encoding="utf-8"?>
<MPD ${attrs.join(' ')}>
${periods}
  <UTCTiming schemeIdUri="urn:mpeg:dash:utc:http-xsdate:2014" value="${timeUrl}"/>
</MPD>
`;
}

function period(id: string, a: number, lengthSegs: number | null, rs: { a: number; b: number }[], mode: 'time' | 'number', codecs: Record<string, string>) {
  const S = channel.segDur;
  const tpl = (ts: number, init: string, base: string, span: (n: number) => { t: number; d: number }) => {
    const pto = mode === 'number' ? ` startNumber="${a}" presentationTimeOffset="${span(a).t}"` : '';
    const media = mode === 'time' ? `${base}/t$Time$.m4s` : `${base}/$Number$.m4s`;
    return `<SegmentTemplate timescale="${ts}"${pto} initialization="${init}" media="${media}">${timeline(rs, span)}</SegmentTemplate>`;
  };
  const v = channel.renditions.map((r) => `      <Representation id="${r.id}" codecs="${codecs[r.id]}" width="${r.width}" height="${r.height}" frameRate="${channel.fps}" bandwidth="${r.bitrate}"/>`).join('\n');
  const subs = channel.subtitleLangs.map((s, i) => `    <AdaptationSet id="${10 + i}" contentType="text" mimeType="application/mp4" lang="${s.code}" segmentAlignment="true">
      <Role schemeIdUri="urn:mpeg:dash:role:2011" value="subtitle"/>
      ${tpl(1000, `sub_${s.code}/init.mp4`, `sub_${s.code}`, textSpan)}
      <Representation id="sub_${s.code}" codecs="wvtt" bandwidth="1000"/>
    </AdaptationSet>`).join('\n');
  return `  <Period id="${id}" start="${dur(a * S)}"${lengthSegs === null ? '' : ` duration="${dur(lengthSegs * S)}"`}>
    <AdaptationSet id="1" contentType="video" mimeType="video/mp4" segmentAlignment="true" startWithSAP="1" maxWidth="1280" maxHeight="720">
      ${tpl(90000, '$RepresentationID$/init.mp4', '$RepresentationID$', videoSpan)}
${v}
    </AdaptationSet>
    <AdaptationSet id="2" contentType="audio" mimeType="audio/mp4" lang="und" segmentAlignment="true" startWithSAP="1">
      ${tpl(AUDIO_RATE, 'audio/init.mp4', 'audio', audioSpan)}
      <Representation id="audio" codecs="mp4a.40.2" audioSamplingRate="${AUDIO_RATE}" bandwidth="128000">
        <AudioChannelConfiguration schemeIdUri="urn:mpeg:dash:23003:3:audio_channel_configuration:2011" value="2"/>
      </Representation>
    </AdaptationSet>
${subs}
  </Period>`;
}
