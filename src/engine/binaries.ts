import path from 'node:path';

export interface FfmpegPaths {
  ffmpeg: string;
  ffprobe: string;
}

/**
 * Where FFmpeg and ffprobe live. `vendorDir` is vendor/ in the repo while developing (filled by
 * scripts/fetch-binaries.ts) or <app resources>/vendor when packaged; the caller decides, so the
 * engine stays free of Electron.
 *
 * FFMPEG_PATH overrides FFmpeg for debugging (e.g. a local build in ../ffmpeg/); ffprobe is then
 * taken from the same folder unless FFPROBE_PATH says otherwise.
 */
export function resolveFfmpegPaths(vendorDir: string, env: NodeJS.ProcessEnv = process.env): FfmpegPaths {
  const ffmpeg = env.FFMPEG_PATH || path.join(vendorDir, 'ffmpeg');
  const ffprobeDir = env.FFMPEG_PATH ? path.dirname(env.FFMPEG_PATH) : vendorDir;
  const ffprobe = env.FFPROBE_PATH || path.join(ffprobeDir, 'ffprobe');
  return { ffmpeg, ffprobe };
}

/** The bundled mkcert (HTTPS certificates); MKCERT_PATH overrides it. */
export function resolveMkcertPath(vendorDir: string, env: NodeJS.ProcessEnv = process.env): string {
  return env.MKCERT_PATH || path.join(vendorDir, 'mkcert');
}
