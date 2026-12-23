import { app } from 'electron';
import path from 'node:path';

/**
 * vendor/ holds FFmpeg, ffprobe and mkcert: bundled into the app's resources when packaged, the repo's vendor/ in dev.
 * The smoke test points it elsewhere (TEST_LIVE_VENDOR_DIR) to show the app without FFmpeg or mkcert.
 */
export function vendorDir(): string {
  if (process.env.TEST_LIVE_VENDOR_DIR) return process.env.TEST_LIVE_VENDOR_DIR;
  return app.isPackaged ? path.join(process.resourcesPath, 'vendor') : path.join(app.getAppPath(), 'vendor');
}
