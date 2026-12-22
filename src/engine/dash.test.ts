import { describe, expect, it } from 'vitest';
import { audioFrameRange } from './audio.ts';
import { audioSpan, dashMpd, segmentFromTime, segmentTimeline, videoSpan, type DashInput } from './dash.ts';
import { Timeline } from './timeline.ts';
import { RENDITION_LADDER } from '../shared/channel-preset.ts';

const D = 6;
const t = (n: number, frac = 0.5) => (n + frac) * D * 1000;
const fresh = () => new Timeline({ segmentDuration: D, windowSegments: 10, epochMs: 0 });
const input: DashInput = {
  renditions: RENDITION_LADDER,
  fps: 30,
  videoCodecs: { '1080p': 'avc1.42C028', '720p': 'avc1.42C01F', '540p': 'avc1.42C01F', '360p': 'avc1.42C01E' },
  audioCodec: 'mp4a.40.2',
  timeUrl: 'https://mac.local:7358/time',
};

/** Expands the SegmentTimeline of the AdaptationSet with this contentType (and lang) into segment start times. */
function times(mpd: string, contentType: string, lang?: string): number[] {
  const as =
    mpd
      .split('<AdaptationSet')
      .find((x) => x.includes(`contentType="${contentType}"`) && (!lang || x.includes(`lang="${lang}"`))) ?? '';
  const tl = /<SegmentTimeline>(.*?)<\/SegmentTimeline>/.exec(as)?.[1] ?? '';
  const out: number[] = [];
  let at = 0;
  for (const m of tl.matchAll(/<S( t="(\d+)")? d="(\d+)"( r="(\d+)")?\/>/g)) {
    if (m[2]) at = Number(m[2]);
    for (let i = 0; i <= Number(m[5] ?? 0); i++) {
      out.push(at);
      at += Number(m[3]);
    }
  }
  return out;
}
const segs = (mpd: string) => times(mpd, 'video').map((x) => x / (D * 90000));

describe('DASH MPD', () => {
  it('is dynamic, with one Period, $Time$ templates, UTCTiming and MUP = segment duration', () => {
    const mpd = dashMpd(fresh(), input, t(100));
    expect(mpd).toMatch(/type="dynamic"/);
    expect(mpd).toMatch(/availabilityStartTime="1970-01-01T00:00:00.000Z"/);
    expect(mpd).toMatch(/timeShiftBufferDepth="PT60S"/);
    expect(mpd).toMatch(/minimumUpdatePeriod="PT6S"/);
    expect(mpd).not.toMatch(/mediaPresentationDuration/);
    expect(mpd.match(/<Period/g)).toHaveLength(1);
    expect(mpd.match(/<SegmentTimeline>/g)).toHaveLength(4);
    expect(mpd).toContain('media="$RepresentationID$/t$Time$.m4s"');
    expect(mpd).toContain(
      '<UTCTiming schemeIdUri="urn:mpeg:dash:utc:http-xsdate:2014" value="https://mac.local:7358/time"/>',
    );
    expect(mpd).toContain('maxWidth="1920" maxHeight="1080"');
    expect(segs(mpd)).toEqual(Array.from({ length: 10 }, (_, i) => 90 + i));
    expect(mpd).toContain('<S t="48600000" d="540000" r="9"/>');
  });

  it('labels the text AdaptationSets (Shaka showed "en (en)" without)', () => {
    const mpd = dashMpd(fresh(), input, t(100));
    expect(mpd).toMatch(/lang="en" segmentAlignment="true">\s*<Label>English<\/Label>/);
    expect(mpd).toMatch(/lang="hu" segmentAlignment="true">\s*<Label>Magyar<\/Label>/);
    expect(mpd).not.toMatch(/value="main"/); // not default-selected
    expect(times(mpd, 'text', 'en')).toEqual(Array.from({ length: 10 }, (_, i) => (90 + i) * 6000));
  });

  it('describes audio with the real frame-aligned segment times', () => {
    const at = times(dashMpd(fresh(), input, t(100)), 'audio');
    expect(at).toHaveLength(10);
    expect(at[0]).toBe(audioFrameRange(90, D).first * 1024);
    for (let i = 1; i < at.length; i++) expect(at[i]).toBe(audioFrameRange(90 + i, D).first * 1024);
  });

  it('stops the timeline during an outage, then jumps over the hole with S@t', () => {
    const tl = fresh();
    tl.apply('outageStart', t(100)); // 101
    expect(segs(dashMpd(tl, input, t(104))).at(-1)).toBe(100);
    tl.apply('outageEnd', t(104)); // 105
    const mpd = dashMpd(tl, input, t(107));
    expect(segs(mpd)).toEqual([97, 98, 99, 100, 105, 106]);
    expect(mpd).toContain('<S t="52380000" d="540000" r="3"/><S t="56700000" d="540000" r="1"/>');
    expect(times(mpd, 'audio')).toHaveLength(6);
    expect(mpd.match(/<Period/g)).toHaveLength(1);
  });

  it('marks program starts in an EventStream', () => {
    const tl = fresh();
    tl.apply('programChange', t(100)); // 101 → Program 2
    const mpd = dashMpd(tl, input, t(105));
    expect(mpd).toContain(
      '<EventStream schemeIdUri="urn:com:leyra:test-live:program:2026" value="program" timescale="1">',
    );
    expect(mpd).toContain('<Event presentationTime="606" id="101">Program 2</Event>');
    expect(dashMpd(fresh(), input, t(100))).not.toContain('EventStream');
  });

  it('turns into the final MPD after End, and back after Go live', () => {
    const tl = fresh();
    tl.apply('end', t(100)); // 101
    const ended = dashMpd(tl, input, t(103));
    expect(ended).toMatch(/type="dynamic"/);
    expect(ended).toMatch(/mediaPresentationDuration="PT606S"/);
    expect(ended).not.toMatch(/minimumUpdatePeriod/);
    expect(segs(ended).at(-1)).toBe(100);
    tl.apply('goLive', t(102)); // 103
    const live = dashMpd(tl, input, t(105));
    expect(live).toMatch(/minimumUpdatePeriod="PT6S"/);
    expect(segs(live).slice(-3)).toEqual([100, 103, 104]);
  });

  it('escapes the UTCTiming URL', () => {
    expect(dashMpd(fresh(), { ...input, timeUrl: 'http://a/time?x=1&y=2' }, t(100))).toContain(
      'value="http://a/time?x=1&amp;y=2"',
    );
  });
});

describe('SegmentTimeline and $Time$ addressing', () => {
  it('compresses contiguous runs and writes t only after a jump', () => {
    expect(segmentTimeline([{ a: 0, b: 2 }], videoSpan(2))).toBe(
      '<SegmentTimeline><S t="0" d="180000" r="2"/></SegmentTimeline>',
    );
    expect(segmentTimeline([], videoSpan(2))).toBe('<SegmentTimeline></SegmentTimeline>');
    const audio = segmentTimeline([{ a: 0, b: 3 }], audioSpan(6));
    expect(audio).toBe('<SegmentTimeline><S t="0" d="288768"/><S d="287744" r="2"/></SegmentTimeline>');
  });

  it('maps $Time$ back to segment numbers for every track', () => {
    expect(segmentFromTime('video', 100 * 540000, 6)).toBe(100);
    expect(segmentFromTime('video', 100 * 540000 + 1, 6)).toBeNull();
    expect(segmentFromTime('text', 100 * 6000, 6)).toBe(100);
    for (const n of [0, 1, 2, 3, 4, 12345, 12346])
      expect(segmentFromTime('audio', audioFrameRange(n, 6).first * 1024, 6)).toBe(n);
    expect(segmentFromTime('audio', audioFrameRange(5, 6).first * 1024 + 1024, 6)).toBeNull();
    expect(segmentFromTime('video', -540000, 6)).toBeNull();
  });
});
