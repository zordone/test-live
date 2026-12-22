import { app } from 'electron';
import path from 'node:path';

/** vendor/ holds FFmpeg, ffprobe and mkcert: bundled into the app's resources when packaged, the repo's vendor/ in dev. */
export function vendorDir(): string {
  return app.isPackaged ? path.join(process.resourcesPath, 'vendor') : path.join(app.getAppPath(), 'vendor');
}
