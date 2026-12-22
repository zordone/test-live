// DASH: a dynamic MPD with one Period and an explicit SegmentTimeline per AdaptationSet. `$Time$` URLs map to the
// same CMAF files HLS uses. Missing segments simply have no S entry: during an outage the timeline stops growing
// (stale MPD), afterwards it resumes with S@t after the hole. Program starts are Events in an EventStream.
import {
  AAC_FRAME,
  AUDIO_BITRATE,
  AUDIO_RATE,
  PROGRAM_MARKER_SCHEME,
  SUBTITLES,
  TEXT_TIMESCALE,
  VIDEO_TIMESCALE,
} from './constants.ts';
import { audioFrameRange } from './audio.ts';
import type { Rendition } from '../shared/channel-preset.ts';
import type { Timeline } from './timeline.ts';

export interface DashInput {
  renditions: readonly Rendition[];
  fps: number;
  videoCodecs: Record<string, string>;
  audioCodec: string;
  /** UTCTiming http-xsdate URL, built from the request's scheme and host. */
  timeUrl: string;
}

type Span = (n: number) => { t: number; d: number };

export const videoSpan =
  (d: number): Span =>
  (n) => ({ t: n * d * VIDEO_TIMESCALE, d: d * VIDEO_TIMESCALE });
export const textSpan =
  (d: number): Span =>
  (n) => ({ t: n * d * TEXT_TIMESCALE, d: d * TEXT_TIMESCALE });
export const audioSpan =
  (d: number): Span =>
  (n) => {
    const r = audioFrameRange(n, d);
    return { t: r.first * AAC_FRAME, d: r.count * AAC_FRAME };
  };

const iso = (ms: number) => new Date(ms).toISOString();
const dur = (s: number) => `PT${s}S`;
const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** S entries over the listed runs; `t` only where the timeline isn't contiguous, `r` for repeats. */
export function segmentTimeline(runs: readonly { a: number; b: number }[], span: Span): string {
  const S: { t: number; d: number; r: number; withT: boolean }[] = [];
  let expected = -1;
  for (const { a, b } of runs) {
    for (let n = a; n <= b; n++) {
      const { t, d } = span(n);
      const last = S.at(-1);
      if (last && t === expected && d === last.d) last.r++;
      else S.push({ t, d, r: 0, withT: t !== expected });
      expected = t + d;
    }
  }
  return `<SegmentTimeline>${S.map((e) => `<S${e.withT ? ` t="${e.t}"` : ''} d="${e.d}"${e.r ? ` r="${e.r}"` : ''}/>`).join('')}</SegmentTimeline>`;
}

/**
 * End keeps type="dynamic" (so Go live can continue on the same URL), drops minimumUpdatePeriod and adds
 * mediaPresentationDuration: the final MPD. Players stop refreshing it and must reload after Go live (correct per spec).
 */
export function dashMpd(tl: Timeline, m: DashInput, now: number): string {
  const d = tl.segmentDuration;
  const ended = tl.isEnded(now);
  const edge = tl.liveEdge(now);
  const runs = tl.listedRuns(now);
  const top = m.renditions[0]!;
  const attrs = [
    'xmlns="urn:mpeg:dash:schema:mpd:2011"',
    'profiles="urn:mpeg:dash:profile:isoff-live:2011,urn:mpeg:dash:profile:cmaf:2019"',
    'type="dynamic"',
    `availabilityStartTime="${iso(tl.epochMs)}"`,
    `publishTime="${iso(now)}"`,
    `timeShiftBufferDepth="${dur(tl.windowSegments * d)}"`,
    'minBufferTime="PT4S"',
    `suggestedPresentationDelay="${dur(d * 3)}"`,
    ended ? `mediaPresentationDuration="${dur((edge + 1) * d)}"` : `minimumUpdatePeriod="${dur(d)}"`,
  ];
  const tpl = (timescale: number, init: string, media: string, span: Span) =>
    `<SegmentTemplate timescale="${timescale}" initialization="${init}" media="${media}">${segmentTimeline(runs, span)}</SegmentTemplate>`;

  const events: string[] = [];
  for (const { a, b } of runs) {
    for (let n = a; n <= b; n++) {
      if (!tl.programStartsAt(n)) continue;
      const p = tl.program(n);
      events.push(`      <Event presentationTime="${n * d}" id="${n}">Program ${p.number}</Event>`);
    }
  }
  const eventStream = events.length
    ? `    <EventStream schemeIdUri="${PROGRAM_MARKER_SCHEME}" value="program" timescale="1">\n${events.join('\n')}\n    </EventStream>\n`
    : '';

  const video = m.renditions
    .map(
      (r) =>
        `      <Representation id="${r.id}" codecs="${m.videoCodecs[r.id]}" width="${r.width}" height="${r.height}" frameRate="${m.fps}" bandwidth="${r.bitrate}"/>`,
    )
    .join('\n');
  const subs = SUBTITLES.map(
    (
      s,
      i,
    ) => `    <AdaptationSet id="${10 + i}" contentType="text" mimeType="application/mp4" lang="${s.code}" segmentAlignment="true">
      <Label>${xml(s.name)}</Label>
      <Role schemeIdUri="urn:mpeg:dash:role:2011" value="subtitle"/>
      ${tpl(TEXT_TIMESCALE, `sub_${s.code}/init.mp4`, `sub_${s.code}/t$Time$.m4s`, textSpan(d))}
      <Representation id="sub_${s.code}" codecs="wvtt" bandwidth="1000"/>
    </AdaptationSet>`,
  ).join('\n');

  return `<?xml version="1.0" encoding="utf-8"?>
<MPD ${attrs.join(' ')}>
  <Period id="p0" start="PT0S">
${eventStream}    <AdaptationSet id="1" contentType="video" mimeType="video/mp4" segmentAlignment="true" startWithSAP="1" maxWidth="${top.width}" maxHeight="${top.height}">
      ${tpl(VIDEO_TIMESCALE, '$RepresentationID$/init.mp4', '$RepresentationID$/t$Time$.m4s', videoSpan(d))}
${video}
    </AdaptationSet>
    <AdaptationSet id="2" contentType="audio" mimeType="audio/mp4" lang="und" segmentAlignment="true" startWithSAP="1">
      ${tpl(AUDIO_RATE, 'audio/init.mp4', 'audio/t$Time$.m4s', audioSpan(d))}
      <Representation id="audio" codecs="${m.audioCodec}" audioSamplingRate="${AUDIO_RATE}" bandwidth="${AUDIO_BITRATE}">
        <AudioChannelConfiguration schemeIdUri="urn:mpeg:dash:23003:3:audio_channel_configuration:2011" value="2"/>
      </Representation>
    </AdaptationSet>
${subs}
  </Period>
  <UTCTiming schemeIdUri="urn:mpeg:dash:utc:http-xsdate:2014" value="${xml(m.timeUrl)}"/>
</MPD>
`;
}

/**
 * Maps a DASH `$Time$` URL (`<track>/t<time>.m4s`) to the segment number HLS uses, or null if `t` isn't a segment
 * start of that track.
 */
export function segmentFromTime(track: 'video' | 'audio' | 'text', t: number, d: number): number | null {
  if (!Number.isSafeInteger(t) || t < 0) return null;
  if (track === 'video' || track === 'text') {
    const step = d * (track === 'video' ? VIDEO_TIMESCALE : TEXT_TIMESCALE);
    return t % step === 0 ? t / step : null;
  }
  if (t % AAC_FRAME) return null;
  const guess = Math.floor(t / (d * AUDIO_RATE));
  for (const n of [guess, guess + 1, guess - 1]) if (audioFrameRange(n, d).first * AAC_FRAME === t) return n;
  return null;
}
