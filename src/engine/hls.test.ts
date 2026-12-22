import { describe, expect, it } from 'vitest';
import { hlsMaster, hlsMedia } from './hls.ts';
import { Timeline } from './timeline.ts';
import { RENDITION_LADDER } from '../shared/channel-preset.ts';

const D = 6;
const t = (n: number, frac = 0.5) => (n + frac) * D * 1000;
const fresh = () => new Timeline({ segmentDuration: D, windowSegments: 10, epochMs: 0 });
const uris = (pl: string) => pl.split('\n').filter((l) => l.endsWith('.m4s') || l.endsWith('.vtt'));
const tag = (pl: string, name: string) => new RegExp(`#${name}:(.*)`).exec(pl)?.[1];
/** Media sequence number of a URI in a playlist. */
const msnOf = (pl: string, uri: string) => Number(tag(pl, 'EXT-X-MEDIA-SEQUENCE')) + uris(pl).indexOf(uri);

describe('HLS master playlist', () => {
  it('lists every rendition with codecs, audio and the two (not default) subtitle tracks', () => {
    const pl = hlsMaster({
      renditions: RENDITION_LADDER.filter((r) => r.id !== '540p'),
      fps: 30,
      videoCodecs: { '1080p': 'avc1.42C028', '720p': 'avc1.42C01F', '360p': 'avc1.42C01E' },
      audioCodec: 'mp4a.40.2',
    });
    expect(pl).toContain(
      '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",DEFAULT=NO,AUTOSELECT=NO,FORCED=NO,URI="sub_en.m3u8"',
    );
    expect(pl).toContain('NAME="Magyar",LANGUAGE="hu",DEFAULT=NO');
    expect(pl).toContain(
      '#EXT-X-STREAM-INF:BANDWIDTH=6128000,RESOLUTION=1920x1080,FRAME-RATE=30.000,CODECS="avc1.42C028,mp4a.40.2",AUDIO="aud",SUBTITLES="subs"\n1080p.m3u8',
    );
    expect(pl.match(/EXT-X-STREAM-INF/g)).toHaveLength(3);
    expect(pl).not.toContain('540p');
  });
});

describe('HLS media playlists', () => {
  it('lists the window up to the live edge with PDT, MAP and the target duration', () => {
    const pl = hlsMedia(fresh(), { kind: 'video', id: '720p' }, t(100));
    expect(uris(pl)).toEqual(Array.from({ length: 10 }, (_, i) => `720p/${90 + i}.m4s`));
    expect(tag(pl, 'EXT-X-TARGETDURATION')).toBe('6');
    expect(tag(pl, 'EXT-X-MEDIA-SEQUENCE')).toBe('90');
    expect(tag(pl, 'EXT-X-DISCONTINUITY-SEQUENCE')).toBe('0');
    expect(tag(pl, 'EXT-X-MAP')).toBe('URI="720p/init.mp4"');
    expect(tag(pl, 'EXT-X-PROGRAM-DATE-TIME')).toBe(new Date(540_000).toISOString());
    expect(pl.match(/#EXTINF:6.00000,/g)).toHaveLength(10);
    expect(pl).not.toContain('ENDLIST');
  });

  it('writes the real audio durations and frame-aligned PDT', () => {
    const pl = hlsMedia(fresh(), { kind: 'audio' }, t(100));
    // 6 s = 281.25 AAC frames: segments hold 281 or 282 frames.
    expect(new Set(pl.match(/#EXTINF:[\d.]+/g))).toEqual(new Set(['#EXTINF:5.99467', '#EXTINF:6.01600']));
    expect(tag(pl, 'EXT-X-MAP')).toBe('URI="audio/init.mp4"');
    expect(tag(pl, 'EXT-X-PROGRAM-DATE-TIME')).toBe(
      new Date((Math.ceil((90 * 6 * 48000) / 1024) * 1024 * 1000) / 48000).toISOString(),
    );
  });

  it('leaves out an outage, resumes with DISCONTINUITY + PDT, and keeps media sequence numbers stable', () => {
    const tl = fresh();
    tl.apply('outageStart', t(100)); // 101
    const during = hlsMedia(tl, { kind: 'video', id: '720p' }, t(104));
    expect(uris(during).at(-1)).toBe('720p/100.m4s'); // stale playlist
    tl.apply('outageEnd', t(104)); // 105
    const pl = hlsMedia(tl, { kind: 'video', id: '720p' }, t(107));
    expect(uris(pl)).toEqual([
      '720p/97.m4s',
      '720p/98.m4s',
      '720p/99.m4s',
      '720p/100.m4s',
      '720p/105.m4s',
      '720p/106.m4s',
    ]);
    expect(pl).toContain(
      `720p/100.m4s\n#EXT-X-DISCONTINUITY\n#EXT-X-PROGRAM-DATE-TIME:${new Date(105 * 6000).toISOString()}\n#EXTINF:6.00000,\n720p/105.m4s`,
    );
    expect(pl).not.toContain('EXT-X-GAP');
    // msn = N − missing before N: the same for #105 on every reload.
    expect(msnOf(pl, '720p/105.m4s')).toBe(101);
    const later = hlsMedia(tl, { kind: 'video', id: '720p' }, t(110));
    expect(msnOf(later, '720p/105.m4s')).toBe(101);
    // Once the gap slides out of the window, the discontinuity sequence counts it.
    const after = hlsMedia(tl, { kind: 'video', id: '720p' }, t(116));
    expect(uris(after)[0]).toBe('720p/106.m4s');
    expect(tag(after, 'EXT-X-DISCONTINUITY-SEQUENCE')).toBe('1');
    expect(msnOf(after, '720p/106.m4s')).toBe(102);
    expect(after).not.toContain('#EXT-X-DISCONTINUITY\n');
  });

  it('starts at the first existing segment when the window begins inside a gap', () => {
    const tl = fresh();
    tl.apply('outageStart', t(100));
    tl.apply('outageEnd', t(104)); // gap 101–104
    const pl = hlsMedia(tl, { kind: 'sub', code: 'en' }, t(112)); // window 102–111
    expect(uris(pl)[0]).toBe('sub_en/105.vtt');
    expect(tag(pl, 'EXT-X-MEDIA-SEQUENCE')).toBe('101');
    expect(tag(pl, 'EXT-X-DISCONTINUITY-SEQUENCE')).toBe('1');
  });

  it('marks program starts with EXT-X-DATERANGE, without a discontinuity', () => {
    const tl = fresh();
    tl.apply('programChange', t(100)); // 101 → Program 2
    const pl = hlsMedia(tl, { kind: 'video', id: '720p' }, t(105));
    expect(pl).toContain(
      `#EXT-X-DATERANGE:ID="program-101",CLASS="com.leyra.test-live.program",START-DATE="${new Date(101 * 6000).toISOString()}",X-PROGRAM-NUMBER=2,X-PROGRAM-TITLE="Program 2"\n#EXTINF:6.00000,\n720p/101.m4s`,
    );
    expect(pl.match(/DATERANGE/g)).toHaveLength(1);
    expect(pl).not.toContain('DISCONTINUITY\n');
  });

  it('adds ENDLIST after End, and drops it on Go live', () => {
    const tl = fresh();
    tl.apply('end', t(100)); // 101
    expect(hlsMedia(tl, { kind: 'video', id: '720p' }, t(100)).trim().endsWith('ENDLIST')).toBe(false); // not reached yet
    const ended = hlsMedia(tl, { kind: 'video', id: '720p' }, t(103));
    expect(ended.trim().endsWith('#EXTINF:6.00000,\n720p/100.m4s\n#EXT-X-ENDLIST')).toBe(true);
    tl.apply('goLive', t(102)); // 103
    const live = hlsMedia(tl, { kind: 'video', id: '720p' }, t(105));
    expect(live).not.toContain('ENDLIST');
    expect(uris(live).slice(-3)).toEqual(['720p/100.m4s', '720p/103.m4s', '720p/104.m4s']);
    expect(live).toContain('#EXT-X-DISCONTINUITY');
    expect(live).toContain('ID="program-103"');
  });
});
