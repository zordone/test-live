// HLS master and media playlists, generated from the timeline. Segment URIs always use the timeline segment number N,
// shared with DASH (which addresses the same files by time).
import { AAC_FRAME, AUDIO_BITRATE, AUDIO_RATE, PROGRAM_MARKER_CLASS, SUBTITLES } from './constants.ts';
import { audioFrameRange } from './audio.ts';
import type { Rendition } from '../shared/channel-preset.ts';
import type { Timeline } from './timeline.ts';

export type TrackKind = { kind: 'video'; id: string } | { kind: 'audio' } | { kind: 'sub'; code: string };

export interface HlsMasterInput {
  renditions: readonly Rendition[];
  fps: number;
  videoCodecs: Record<string, string>;
  audioCodec: string;
}

const iso = (ms: number) => new Date(ms).toISOString();

export function hlsMaster(m: HlsMasterInput): string {
  const out = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    '#EXT-X-INDEPENDENT-SEGMENTS',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Audio",LANGUAGE="und",DEFAULT=YES,AUTOSELECT=YES,CHANNELS="2",URI="audio.m3u8"',
  ];
  for (const s of SUBTITLES) {
    out.push(
      `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="${s.name}",LANGUAGE="${s.code}",DEFAULT=NO,AUTOSELECT=NO,FORCED=NO,URI="sub_${s.code}.m3u8"`,
    );
  }
  for (const r of m.renditions) {
    const codecs = `${m.videoCodecs[r.id]},${m.audioCodec}`;
    out.push(
      `#EXT-X-STREAM-INF:BANDWIDTH=${r.bitrate + AUDIO_BITRATE},RESOLUTION=${r.width}x${r.height},FRAME-RATE=${m.fps.toFixed(3)},CODECS="${codecs}",AUDIO="aud",SUBTITLES="subs"`,
      `${r.id}.m3u8`,
    );
  }
  return out.join('\n') + '\n';
}

/**
 * Media playlist. Missing segments (outage, ended → go live) are left out, and the next segment gets
 * EXT-X-DISCONTINUITY + EXT-X-PROGRAM-DATE-TIME: what most origins emit for encoder loss, and what every player
 * supports. Media sequence numbers stay consecutive and stable across reloads (msn = N − missing segments before N);
 * EXT-X-DISCONTINUITY-SEQUENCE counts the gaps that slid out. Program starts get an EXT-X-DATERANGE (no discontinuity).
 */
export function hlsMedia(tl: Timeline, track: TrackKind, now: number): string {
  const d = tl.segmentDuration;
  const runs = tl.listedRuns(now);
  const first = runs[0]?.a ?? Math.max(tl.liveEdge(now) + 1, 0);
  const out = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    `#EXT-X-TARGETDURATION:${d}`,
    `#EXT-X-MEDIA-SEQUENCE:${first - tl.missingBefore(first)}`,
    `#EXT-X-DISCONTINUITY-SEQUENCE:${tl.gapsBefore(first)}`,
  ];
  if (track.kind === 'video') out.push(`#EXT-X-MAP:URI="${track.id}/init.mp4"`);
  if (track.kind === 'audio') out.push('#EXT-X-MAP:URI="audio/init.mp4"');
  runs.forEach(({ a, b }, i) => {
    for (let n = a; n <= b; n++) {
      let duration = d;
      let startMs = tl.segStartMs(n);
      if (track.kind === 'audio') {
        const r = audioFrameRange(n, d);
        duration = (r.count * AAC_FRAME) / AUDIO_RATE;
        startMs = tl.epochMs + (r.first * AAC_FRAME * 1000) / AUDIO_RATE;
      }
      if (n === a) {
        if (i > 0) out.push('#EXT-X-DISCONTINUITY');
        out.push(`#EXT-X-PROGRAM-DATE-TIME:${iso(startMs)}`);
      }
      if (tl.programStartsAt(n)) {
        const p = tl.program(n);
        out.push(
          `#EXT-X-DATERANGE:ID="program-${n}",CLASS="${PROGRAM_MARKER_CLASS}",START-DATE="${iso(tl.segStartMs(n))}",X-PROGRAM-NUMBER=${p.number},X-PROGRAM-TITLE="Program ${p.number}"`,
        );
      }
      out.push(`#EXTINF:${duration.toFixed(5)},`);
      out.push(
        track.kind === 'video'
          ? `${track.id}/${n}.m4s`
          : track.kind === 'audio'
            ? `audio/${n}.m4s`
            : `sub_${track.code}/${n}.vtt`,
      );
    }
  });
  if (tl.isEnded(now)) out.push('#EXT-X-ENDLIST');
  return out.join('\n') + '\n';
}
