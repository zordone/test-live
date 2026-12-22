import { describe, expect, it } from 'vitest';
import { resolveFfmpegPaths, resolveMkcertPath } from './binaries.ts';

describe('resolveFfmpegPaths', () => {
  it('uses the vendor directory by default', () => {
    expect(resolveFfmpegPaths('/app/vendor', {})).toEqual({
      ffmpeg: '/app/vendor/ffmpeg',
      ffprobe: '/app/vendor/ffprobe',
    });
  });

  it('lets FFMPEG_PATH override, with ffprobe from the same folder', () => {
    expect(resolveFfmpegPaths('/app/vendor', { FFMPEG_PATH: '/dev/ffmpeg/ffmpeg' })).toEqual({
      ffmpeg: '/dev/ffmpeg/ffmpeg',
      ffprobe: '/dev/ffmpeg/ffprobe',
    });
  });

  it('lets FFPROBE_PATH override ffprobe on its own', () => {
    expect(resolveFfmpegPaths('/app/vendor', { FFPROBE_PATH: '/x/ffprobe' })).toEqual({
      ffmpeg: '/app/vendor/ffmpeg',
      ffprobe: '/x/ffprobe',
    });
  });
});

describe('resolveMkcertPath', () => {
  it('uses the vendor directory, MKCERT_PATH overrides', () => {
    expect(resolveMkcertPath('/app/vendor', {})).toBe('/app/vendor/mkcert');
    expect(resolveMkcertPath('/app/vendor', { MKCERT_PATH: '/x/mkcert' })).toBe('/x/mkcert');
  });
});
