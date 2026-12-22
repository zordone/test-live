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

/** Media playlist. Missing segments (outage, ended-then-live-again) are listed with EXT-X-GAP so numbering and timing stay continuous. */
export function hlsMedia(tl: Timeline, k: Kind, now = Date.now()) {
  const edge = tl.liveEdge(now);
  const first = Math.max(tl.windowStart(now), 0);
  const out = ['#EXTM3U', '#EXT-X-VERSION:7', `#EXT-X-TARGETDURATION:${channel.segDur}`, `#EXT-X-MEDIA-SEQUENCE:${first}`];
  if (k.kind === 'video') out.push(`#EXT-X-MAP:URI="${k.id}/init.mp4"`);
  if (k.kind === 'audio') out.push('#EXT-X-MAP:URI="audio/init.mp4"');
  let lastWasGap = false;
  for (let n = first; n <= edge; n++) {
    const exists = tl.exists(n);
    let dur = channel.segDur, startMs = tl.segStartMs(n);
    if (k.kind === 'audio') { const r = audioFrameRange(n); dur = (r.count * AAC_FRAME) / AUDIO_RATE; startMs = epochMs + (r.first * AAC_FRAME * 1000) / AUDIO_RATE; }
    if (n === first || lastWasGap) out.push(`#EXT-X-PROGRAM-DATE-TIME:${iso(startMs)}`);
    const prog = tl.program(n);
    if (exists && n > first && prog.startSeg === n) {
      out.push(`#EXT-X-DATERANGE:ID="program-${prog.number}",CLASS="com.example.program",START-DATE="${iso(tl.segStartMs(n))}",X-PROGRAM="Program ${prog.number}"`);
    }
    if (!exists) out.push('#EXT-X-GAP');
    out.push(`#EXTINF:${dur.toFixed(5)},`);
    out.push(k.kind === 'video' ? `${k.id}/${n}.m4s` : k.kind === 'audio' ? `audio/${n}.m4s` : `sub_${k.code}/${n}.vtt`);
    lastWasGap = !exists;
  }
  if (tl.isEnded(now)) out.push('#EXT-X-ENDLIST');
  return out.join('\n') + '\n';
}

const dur = (s: number) => `PT${s}S`;

/**
 * Dynamic MPD with $Number$ addressing (segment N starts at N*segDur after the epoch).
 * Completed gaps (outage that ended, end → go live) split the timeline into Periods: each Period covers one
 * continuous run of segments [a, b) with startNumber = a and presentationTimeOffset = a*segDur, and the next
 * Period starts after the gap. End = keep type dynamic, drop minimumUpdatePeriod, add mediaPresentationDuration.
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
  // An open outage ends the current Period right away (DASH-IF "early terminated period"): players stop at the
  // Period end and keep polling the MPD instead of requesting segments that will never exist.
  const gaps = [...tl.outages(), ...tl.endings().filter((g) => g.to !== Infinity)].sort((x, y) => x.from - y.from);
  const runs: { a: number; b: number }[] = [];
  let a = 0;
  for (const g of gaps) { runs.push({ a, b: g.from }); a = g.to; }
  if (a !== Infinity) runs.push({ a, b: Infinity });
  const periods = runs.filter((r) => r.b === Infinity || r.b > tl.windowStart(now)).map((r) => period(r.a, r.b, r.b === Infinity, codecs));
  return `<?xml version="1.0" encoding="utf-8"?>
<MPD ${attrs.join(' ')}>
${periods.join('\n')}
  <UTCTiming schemeIdUri="urn:mpeg:dash:utc:http-xsdate:2014" value="${timeUrl}"/>
</MPD>
`;
}

function period(a: number, b: number, last: boolean, codecs: Record<string, string>) {
  const S = channel.segDur;
  const tpl = (ts: number, init: string, media: string) =>
    `<SegmentTemplate timescale="${ts}" duration="${S * ts}" startNumber="${a}" presentationTimeOffset="${a * S * ts}" initialization="${init}" media="${media}"/>`;
  const v = channel.renditions.map((r) => `      <Representation id="${r.id}" codecs="${codecs[r.id]}" width="${r.width}" height="${r.height}" frameRate="${channel.fps}" bandwidth="${r.bitrate}"/>`).join('\n');
  const subs = channel.subtitleLangs.map((s, i) => `    <AdaptationSet id="${10 + i}" contentType="text" mimeType="application/mp4" lang="${s.code}" segmentAlignment="true">
      <Role schemeIdUri="urn:mpeg:dash:role:2011" value="subtitle"/>
      ${tpl(1000, `sub_${s.code}/init.mp4`, `sub_${s.code}/$Number$.m4s`)}
      <Representation id="sub_${s.code}" codecs="wvtt" bandwidth="1000"/>
    </AdaptationSet>`).join('\n');
  return `  <Period id="p${a}" start="${dur(a * S)}"${last ? '' : ` duration="${dur((b - a) * S)}"`}>
    <AdaptationSet id="1" contentType="video" mimeType="video/mp4" segmentAlignment="true" startWithSAP="1" maxWidth="1280" maxHeight="720">
      ${tpl(90000, '$RepresentationID$/init.mp4', '$RepresentationID$/$Number$.m4s')}
${v}
    </AdaptationSet>
    <AdaptationSet id="2" contentType="audio" mimeType="audio/mp4" lang="und" segmentAlignment="true" startWithSAP="1">
      ${tpl(AUDIO_RATE, 'audio/init.mp4', 'audio/$Number$.m4s')}
      <Representation id="audio" codecs="mp4a.40.2" audioSamplingRate="${AUDIO_RATE}" bandwidth="128000">
        <AudioChannelConfiguration schemeIdUri="urn:mpeg:dash:23003:3:audio_channel_configuration:2011" value="2"/>
      </Representation>
    </AdaptationSet>
${subs}
  </Period>`;
}
