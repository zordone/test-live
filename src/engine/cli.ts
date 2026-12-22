// Headless dev entry (`yarn engine`): runs the engine with the Default channel on http://127.0.0.1:7357.
// The app's real listeners (dual stack, HTTPS, port fallback) arrive in M2.
//
//   yarn engine                  Default channel, DVR off
//   yarn engine --dvr            DVR on (30 min window)
//   yarn engine --channels 2     two channels (default, ch2)
//   yarn engine --port 8000
import http from 'node:http';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { resolveFfmpegPaths } from './binaries.ts';
import { Engine } from './engine.ts';
import { createHandler } from './http.ts';
import { defaultPreset } from '../shared/channel-preset.ts';
import { DEFAULT_PORTS } from '../shared/app-info.ts';

const { values } = parseArgs({
  options: {
    dvr: { type: 'boolean', default: false },
    channels: { type: 'string', default: '1' },
    port: { type: 'string', default: String(DEFAULT_PORTS.http) },
  },
});

const vendorDir = path.join(import.meta.dirname, '..', '..', 'vendor');
const { ffmpeg } = resolveFfmpegPaths(vendorDir);
const engine = await Engine.create({ ffmpeg, font: process.env.FONT_PATH });

const count = Math.max(1, Number(values.channels));
for (let i = 1; i <= count; i++) {
  const preset = i === 1 ? defaultPreset('default', 'Default') : defaultPreset(`ch${i}`, `Channel ${i}`);
  preset.dvr.enabled = values.dvr;
  await engine.startChannel(preset);
}

const port = Number(values.port);
const server = http.createServer(createHandler(engine));
server.listen(port, '127.0.0.1', () => {
  const base = `http://127.0.0.1:${port}`;
  console.log(`Test Live engine on ${base} (this Mac only)`);
  for (const ch of engine.channels()) {
    console.log(`  ${ch.preset.name}`);
    console.log(`    HLS   ${base}/ch/${ch.id}/master.m3u8`);
    console.log(`    DASH  ${base}/ch/${ch.id}/manifest.mpd`);
    console.log(
      `    State ${base}/api/ch/${ch.id}/state · controls: curl -X POST ${base}/api/ch/${ch.id}/{program-change|outage|end|go-live}`,
    );
  }
  console.log(`  Stats ${base}/api/stats`);
});

const shutdown = () => {
  server.close();
  engine.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
