// Headless dev entry (`yarn engine`): the engine and its stream server, as the app runs them, without the UI.
// Streams on HTTP 7357 and HTTPS 7358 (next free port if taken), on all interfaces (IPv4 and IPv6), so phones on the
// same network can play them. The control API answers on this Mac only.
//
//   yarn engine                    Default channel, DVR off
//   yarn engine --dvr              DVR on (30 min window)
//   yarn engine --channels 2       two channels (default, ch2)
//   yarn engine --port 8000        preferred HTTP port (HTTPS: --https-port)
//   yarn engine --no-https         HTTP only
//   yarn engine --trust-ca         trust the local CA on this Mac (login keychain; macOS asks for your password), exit
//   yarn engine --untrust-ca       remove that trust again, exit
import path from 'node:path';
import { parseArgs } from 'node:util';
import { resolveFfmpegPaths, resolveMkcertPath } from './binaries.ts';
import { CertManager, defaultTlsDir } from './certs.ts';
import { Engine } from './engine.ts';
import { devPlayerAssets } from './player-assets.ts';
import { StreamServer } from './server.ts';
import { defaultPreset } from '../shared/channel-preset.ts';
import { APP_NAME, DEFAULT_PORTS } from '../shared/app-info.ts';

const { values } = parseArgs({
  options: {
    dvr: { type: 'boolean', default: false },
    channels: { type: 'string', default: '1' },
    port: { type: 'string', default: String(DEFAULT_PORTS.http) },
    'https-port': { type: 'string', default: String(DEFAULT_PORTS.https) },
    'no-https': { type: 'boolean', default: false },
    'tls-dir': { type: 'string', default: defaultTlsDir(APP_NAME) },
    'trust-ca': { type: 'boolean', default: false },
    'untrust-ca': { type: 'boolean', default: false },
  },
});

const root = path.join(import.meta.dirname, '..', '..');
const vendorDir = path.join(root, 'vendor');
const certs = new CertManager({ mkcert: resolveMkcertPath(vendorDir), dir: values['tls-dir'] });

if (values['trust-ca'] || values['untrust-ca']) {
  if (!certs.caPem()) {
    console.error('No CA yet: run `yarn engine` once first (it creates the CA and the HTTPS certificate).');
    process.exit(1);
  }
  let trusted: boolean;
  if (values['trust-ca']) {
    console.log(`Trusting "${certs.caName()}" for this macOS user (macOS asks for your password)…`);
    trusted = await certs.trustCa();
  } else {
    console.log(`Removing the trust in "${certs.caName()}" (macOS may ask for your password)…`);
    trusted = await certs.untrustCa();
  }
  console.log(`Done. Trusted on this Mac: ${trusted ? 'yes' : 'no'}`);
  process.exit(0);
}

const { ffmpeg } = resolveFfmpegPaths(vendorDir);
const engine = await Engine.create({ ffmpeg, font: process.env.FONT_PATH });

const count = Math.max(1, Number(values.channels));
for (let i = 1; i <= count; i++) {
  const preset = i === 1 ? defaultPreset('default', 'Default') : defaultPreset(`ch${i}`, `Channel ${i}`);
  preset.dvr.enabled = values.dvr;
  await engine.startChannel(preset);
}

const server = await StreamServer.start({
  engine,
  ports: { http: Number(values.port), https: Number(values['https-port']) },
  certs: values['no-https'] ? undefined : certs,
  player: devPlayerAssets(root),
  onNetworkChange: () => printUrls(),
});

function printUrls() {
  const urls = server.urls();
  console.log(`\n${APP_NAME} engine · ${server.network.hostname}`);
  for (const [scheme, u] of Object.entries(urls)) {
    if (!u) continue;
    console.log(`  ${scheme.toUpperCase().padEnd(5)} this Mac ${u.local} · network ${u.network.join(' · ')}`);
  }
  if (!urls.https) console.log(`  HTTPS off: ${server.httpsError}`);
  const base = urls.http.local;
  for (const ch of engine.channels()) {
    console.log(`  ${ch.preset.name}`);
    console.log(`    HLS   ${base}/ch/${ch.id}/master.m3u8`);
    console.log(`    DASH  ${base}/ch/${ch.id}/manifest.mpd`);
    console.log(
      `    State ${base}/api/ch/${ch.id}/state · controls (this Mac only): curl -X POST ${base}/api/ch/${ch.id}/{program-change|outage|end|go-live}`,
    );
  }
  console.log(`  Test page  ${base}/player.html  (other devices: ${urls.http.network[0]}/player.html)`);
  if (urls.https) {
    console.log(`  Phones: trust the CA once via ${urls.http.network[0]}/ca (steps: docs/engine.md, "HTTPS")`);
    void certs
      .isCaTrusted()
      .then((ok) =>
        console.log(
          `  This Mac trusts the CA "${certs.caName()}": ${ok ? 'yes' : 'no (yarn engine --trust-ca, once)'}`,
        ),
      );
  }
  console.log(`  Stats ${base}/api/stats`);
}
printUrls();

const shutdown = () => {
  void server.close().then(() => {
    engine.close();
    process.exit(0);
  });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
