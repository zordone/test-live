// Text the UI shows, kept out of the components so it can be unit-tested: preset summaries, durations, the event log
// and the stream URLs.
import { RENDITION_LADDER, type ChannelPreset } from './channel-preset.ts';
import type { AppSettings, LogEntry, ServerView, TimelineEventLike } from './ipc.ts';

const pad = (n: number) => String(n).padStart(2, '0');

/** `HH:MM:SS` in local time. */
export function clockTime(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** `HH:MM:SS` for a duration (uptime). */
export function hms(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
}

/** `MM:SS` for a duration (outage timer); minutes keep counting past 59. */
export function mmss(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
}

/** `5 min`, `30 min`, `1 h`. */
export function windowLabel(minutes: number): string {
  return minutes % 60 === 0 ? `${minutes / 60} h` : `${minutes} min`;
}

export function playersLabel(n: number): string {
  return `${n} ${n === 1 ? 'player' : 'players'} connected`;
}

/** The channel card's DVR line: `Off · 60 s window`, `On · 30 min window`. */
export function dvrLabel(p: Pick<ChannelPreset, 'dvr'>): string {
  return p.dvr.enabled ? `On · ${windowLabel(p.dvr.windowMinutes)} window` : 'Off · 60 s window';
}

/**
 * Renditions: a contiguous run of three or more as a range with the count (`1080p – 360p (4)`), anything else as a
 * list (`720p, 360p`).
 */
export function renditionsLabel(p: Pick<ChannelPreset, 'renditions'>): string {
  const idx = p.renditions.map((id) => RENDITION_LADDER.findIndex((r) => r.id === id)).sort((a, b) => a - b);
  const ids = idx.map((i) => RENDITION_LADDER[i]!.id);
  const contiguous = idx.every((v, i) => i === 0 || v === idx[i - 1]! + 1);
  if (ids.length >= 3 && contiguous) return `${ids[0]} – ${ids.at(-1)} (${ids.length})`;
  return ids.join(', ');
}

/** The sidebar's line under a channel name: `DVR off · 6 s · 4 renditions`. */
export function presetSummary(p: ChannelPreset): string {
  const dvr = p.dvr.enabled ? `DVR ${windowLabel(p.dvr.windowMinutes)}` : 'DVR off';
  const n = p.renditions.length;
  return `${dvr} · ${p.segmentDuration} s · ${n} ${n === 1 ? 'rendition' : 'renditions'}`;
}

/** The Advanced section's summary: `6 s · 30 fps · 4 renditions`. */
export function advancedSummary(p: Pick<ChannelPreset, 'segmentDuration' | 'frameRate' | 'renditions'>): string {
  const n = p.renditions.length;
  return `${p.segmentDuration} s · ${p.frameRate} fps · ${n} ${n === 1 ? 'rendition' : 'renditions'}`;
}

/**
 * The event log lines for a channel's timeline events (oldest first in, oldest first out). Go live and the program it
 * starts are one line; an outage's end says how long the gap was.
 */
export function timelineLog(events: readonly TimelineEventLike[], segmentDuration: number): LogEntry[] {
  const out: LogEntry[] = [];
  let outageFrom: number | null = null;
  for (let i = 0; i < events.length; i++) {
    const e = events[i]!;
    const at = Date.parse(e.at);
    switch (e.type) {
      case 'programChange':
        out.push({ at, text: `Program change → Program ${e.program}` });
        break;
      case 'goLive': {
        const next = events[i + 1];
        if (next?.type === 'programChange' && next.seg === e.seg) {
          out.push({ at, text: `Went live again → Program ${next.program}` });
          i++;
        } else out.push({ at, text: 'Went live again' });
        break;
      }
      case 'outageStart':
        outageFrom = e.seg;
        out.push({ at, text: 'Outage started' });
        break;
      case 'outageEnd': {
        const gap = outageFrom === null ? null : (e.seg - outageFrom) * segmentDuration;
        outageFrom = null;
        // Ended at the boundary it would have started at: nothing went missing.
        out.push({
          at,
          text: gap === null ? 'Outage ended' : gap === 0 ? 'Outage ended · no gap' : `Outage ended · ${gap} s gap`,
        });
        break;
      }
      case 'end':
        out.push({ at, text: 'Stream ended' });
        break;
    }
  }
  return out;
}

export type AddressMode = 'local' | 'network';

/**
 * The base URL streams are offered under: localhost for this Mac, the Mac's IP for other devices. Plain HTTP works
 * everywhere with no setup; HTTPS (the certificate covers localhost and the IPs) when asked for and running, for pages
 * served over HTTPS (they can't load plain HTTP streams).
 */
export function baseUrl(
  server: Pick<ServerView, 'ports' | 'hostname' | 'addresses'>,
  mode: AddressMode,
  https = false,
): string {
  const host = mode === 'local' ? 'localhost' : deviceHost(server);
  return https && server.ports.https !== null
    ? `https://${host}:${server.ports.https}`
    : `http://${host}:${server.ports.http}`;
}

export function streamUrls(base: string, channelId: string): { hls: string; dash: string } {
  return { hls: `${base}/ch/${channelId}/master.m3u8`, dash: `${base}/ch/${channelId}/manifest.mpd` };
}

/**
 * The host other devices should use: the Mac's primary IPv4 address. Every device reaches it, while `.local` names
 * need mDNS (often missing on Android). The `.local` name only when there is no IPv4 address.
 */
export function deviceHost(server: Pick<ServerView, 'addresses' | 'hostname'>): string {
  return server.addresses[0] ?? server.hostname;
}

/**
 * What the Stream URLs card should say about its URLs: a preferred port that was taken (the URLs use another one),
 * HTTPS that is switched on but not running (the URLs fall back to plain HTTP), or a certificate that doesn't cover the
 * Mac's new address. Nothing while the server is down: the app's problem banner covers that.
 */
export function urlNotices(
  server: Pick<ServerView, 'ready' | 'ports' | 'httpsError' | 'certError'>,
  settings: Pick<AppSettings, 'https' | 'ports'>,
): string[] {
  if (!server.ready) return [];
  const out: string[] = [];
  const https = settings.https && server.ports.https !== null;
  if (settings.https && !https) out.push("HTTPS isn't working, so these URLs use plain HTTP.");
  if (https && server.certError) out.push("The HTTPS certificate doesn't cover the Mac's new address yet.");
  const [wanted, actual] = https
    ? [settings.ports.https, server.ports.https]
    : [settings.ports.http, server.ports.http];
  if (actual !== wanted) out.push(`Port ${wanted} is taken, so these URLs use ${actual}.`);
  return out;
}
