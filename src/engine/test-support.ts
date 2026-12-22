// Helpers for engine tests that need the real FFmpeg and mkcert (fetched into vendor/ by `yarn install`).
import path from 'node:path';
import { resolveFfmpegPaths, resolveMkcertPath } from './binaries.ts';

export const VENDOR_DIR = path.join(import.meta.dirname, '..', '..', 'vendor');
export const REPO_ROOT = path.join(import.meta.dirname, '..', '..');
export const { ffmpeg: FFMPEG, ffprobe: FFPROBE } = resolveFfmpegPaths(VENDOR_DIR);
export const MKCERT = resolveMkcertPath(VENDOR_DIR);
