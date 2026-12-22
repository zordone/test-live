import path from 'node:path';

export interface Rendition { id: string; width: number; height: number; bitrate: number; label: string }

export interface ChannelConfig {
  id: string;
  name: string;
  segDur: number;          // seconds (integer)
  fps: number;
  dvr: boolean;
  dvrWindow: number;       // seconds, used when dvr = true
  noDvrWindow: number;     // seconds, the "DVR off" sliding window
  programNominal: number;  // seconds; must be a multiple of segDur
  renditions: Rendition[];
  subtitleLangs: { code: string; lang3: string; name: string; prefix: string }[];
  palette: string[];       // close-to-black background per program
  beepEvery: number;       // seconds between audio beeps (8 s loop must be a multiple)
}

export const channel: ChannelConfig = {
  id: 'default',
  name: 'Default',
  segDur: 6,
  fps: 30,
  dvr: process.env.DVR !== 'off',
  dvrWindow: 30 * 60,
  noDvrWindow: 60,
  programNominal: 15 * 60, // fixed: programs auto-advance after 15 min; 'program change' ends one early
  renditions: [
    { id: '720p', width: 1280, height: 720, bitrate: 3_500_000, label: '720p  3.5 Mbps' },
    { id: '360p', width: 640, height: 360, bitrate: 800_000, label: '360p  0.8 Mbps' },
  ],
  subtitleLangs: [
    { code: 'en', lang3: 'eng', name: 'English', prefix: '[EN]' },
    { code: 'hu', lang3: 'hun', name: 'Magyar', prefix: '[HU]' },
  ],
  palette: ['#121E33', '#172B1D', '#2A1824', '#2A2112', '#16262A', '#20182D'], // close-to-black, one per program
  beepEvery: 4,
};

export const windowSeconds = () => (channel.dvr ? channel.dvrWindow : channel.noDvrWindow);
export const windowSegments = () => Math.max(6, Math.round(windowSeconds() / channel.segDur));

/** Fixed timeline origin: UTC midnight of the day the server starts (override with EPOCH=ISO). Media time = seconds since epoch. */
export const epochMs: number = process.env.EPOCH ? Date.parse(process.env.EPOCH) : (() => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); return d.getTime(); })();

export const VIDEO_TIMESCALE = 90000;
export const AUDIO_RATE = 48000;
export const AAC_FRAME = 1024;
export const TEXT_TIMESCALE = 1000;

export const PORT = Number(process.env.PORT ?? 8080);
/** Listen address. Default: this Mac only. HOST=0.0.0.0 (npm run start:lan) makes it reachable from phones on the LAN. */
export const HOST = process.env.HOST ?? '127.0.0.1';

const ffDir = '/Users/zord/Development/ffmpeg';
export const FFMPEG = process.env.FFMPEG_PATH ?? path.join(ffDir, 'ffmpeg');
export const FONT = process.env.FONT_PATH ?? '/System/Library/Fonts/Menlo.ttc';
export const MAX_PARALLEL_RENDERS = 4;
export const CACHE_BYTES = 300 * 1024 * 1024;
