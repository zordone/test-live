import { describe, expect, it } from 'vitest';
import { defaultPreset } from './channel-preset.ts';
import {
  advancedSummary,
  baseUrl,
  deviceHost,
  dvrLabel,
  hms,
  mmss,
  playersLabel,
  presetSummary,
  renditionsLabel,
  streamUrls,
  timelineLog,
  windowLabel,
  urlNotices,
} from './format.ts';
import type { TimelineEventLike } from './ipc.ts';

const p = defaultPreset('x');

describe('UI text', () => {
  it('formats durations', () => {
    expect(hms(3_151_000)).toBe('00:52:31');
    expect(hms(-5)).toBe('00:00:00');
    expect(mmss(34_900)).toBe('00:34');
    expect(mmss(3_725_000)).toBe('62:05');
  });

  it('describes presets like the design', () => {
    expect(presetSummary(p)).toBe('DVR off · 6 s · 4 renditions');
    expect(presetSummary({ ...p, dvr: { enabled: true, windowMinutes: 60 } })).toBe('DVR 1 h · 6 s · 4 renditions');
    expect(
      presetSummary({ ...p, dvr: { enabled: true, windowMinutes: 30 }, segmentDuration: 4, renditions: ['540p'] }),
    ).toBe('DVR 30 min · 4 s · 1 rendition');
    expect(dvrLabel(p)).toBe('Off · 60 s window');
    expect(dvrLabel({ dvr: { enabled: true, windowMinutes: 30 } })).toBe('On · 30 min window');
    expect(windowLabel(5)).toBe('5 min');
    expect(windowLabel(60)).toBe('1 h');
    expect(advancedSummary(p)).toBe('6 s · 30 fps · 4 renditions');
    expect(playersLabel(1)).toBe('1 player connected');
    expect(playersLabel(2)).toBe('2 players connected');
  });

  it('shows renditions as a range when contiguous, else as a list', () => {
    expect(renditionsLabel(p)).toBe('1080p – 360p (4)');
    expect(renditionsLabel({ renditions: ['720p', '540p', '360p'] })).toBe('720p – 360p (3)');
    expect(renditionsLabel({ renditions: ['720p', '360p'] })).toBe('720p, 360p');
    expect(renditionsLabel({ renditions: ['1080p', '720p', '360p'] })).toBe('1080p, 720p, 360p');
  });

  it('turns timeline events into event log lines', () => {
    const at = (s: number) => new Date(Date.UTC(2026, 11, 23, 12, 0, s)).toISOString();
    const events: TimelineEventLike[] = [
      { type: 'programChange', seg: 10, at: at(1), program: 4 },
      { type: 'outageStart', seg: 12, at: at(2) },
      { type: 'outageEnd', seg: 17, at: at(30) },
      { type: 'outageStart', seg: 18, at: at(31) },
      { type: 'outageEnd', seg: 20, at: at(40) },
      { type: 'end', seg: 20, at: at(40) },
      { type: 'goLive', seg: 25, at: at(50) },
      { type: 'programChange', seg: 25, at: at(50), program: 5 },
    ];
    expect(timelineLog(events, 6).map((l) => l.text)).toEqual([
      'Program change → Program 4',
      'Outage started',
      'Outage ended · 30 s gap',
      'Outage started',
      'Outage ended · 12 s gap',
      'Stream ended',
      'Went live again → Program 5',
    ]);
    expect(timelineLog(events, 6)[0]!.at).toBe(Date.parse(at(1)));
  });

  it('builds stream URLs for this Mac and the network', () => {
    const server = { ports: { http: 7357, https: 7358 }, hostname: 'mbp.local', addresses: ['192.168.1.5'] };
    expect(baseUrl(server, 'local')).toBe('http://localhost:7357');
    expect(baseUrl(server, 'local', true)).toBe('https://localhost:7358');
    expect(baseUrl(server, 'network')).toBe('http://192.168.1.5:7357');
    expect(baseUrl(server, 'network', true)).toBe('https://192.168.1.5:7358');
    expect(baseUrl({ ...server, ports: { http: 7359, https: null } }, 'network', true)).toBe('http://192.168.1.5:7359');
    expect(streamUrls('http://localhost:7357', 'default')).toEqual({
      hls: 'http://localhost:7357/ch/default/master.m3u8',
      dash: 'http://localhost:7357/ch/default/manifest.mpd',
    });
    expect(deviceHost(server)).toBe('192.168.1.5');
    expect(deviceHost({ ...server, addresses: [] })).toBe('mbp.local');
  });
});

describe('urlNotices', () => {
  const server = { ready: true, ports: { http: 7357, https: 7358 }, httpsError: null, certError: null };
  const settings = { https: false, ports: { http: 7357, https: 7358 } };
  it('says nothing when all is as set', () => {
    expect(urlNotices(server, settings)).toEqual([]);
    expect(urlNotices({ ...server, ready: false, ports: { http: 9, https: null } }, settings)).toEqual([]);
  });
  it('names a taken port for the scheme in use', () => {
    const moved = { ...server, ports: { http: 7359, https: 7360 } };
    expect(urlNotices(moved, settings)).toEqual(['Port 7357 is taken, so these URLs use 7359.']);
    expect(urlNotices(moved, { ...settings, https: true })).toEqual(['Port 7358 is taken, so these URLs use 7360.']);
  });
  it('says when HTTPS is on but not working, or its certificate is behind', () => {
    const noHttps = { ...server, ports: { http: 7357, https: null }, httpsError: 'mkcert is missing' };
    expect(urlNotices(noHttps, { ...settings, https: true })).toEqual([
      "HTTPS isn't working, so these URLs use plain HTTP.",
    ]);
    expect(urlNotices({ ...server, certError: 'x' }, { ...settings, https: true })).toEqual([
      "The HTTPS certificate doesn't cover the Mac's new address yet.",
    ]);
  });
});
