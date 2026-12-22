// Helpers for engine tests that need the real FFmpeg (fetched into vendor/ by `yarn install`).
import path from 'node:path';
import { resolveFfmpegPaths } from './binaries.ts';

export const VENDOR_DIR = path.join(import.meta.dirname, '..', '..', 'vendor');
export const { ffmpeg: FFMPEG, ffprobe: FFPROBE } = resolveFfmpegPaths(VENDOR_DIR);
