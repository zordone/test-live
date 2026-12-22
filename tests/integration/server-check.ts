// The stream server as phones see it: both schemes on IPv4 and IPv6, the Mac's .local name and LAN address, /ca over
// plain HTTP only, the control API closed to other devices, and the test page served with its libraries (no CDN).
import type { StreamServer } from '../../src/engine/server.ts';
import { PLAYER_LIBS } from '../../src/engine/player-assets.ts';
import type { Report } from './lib.ts';
import { get } from './lib.ts';

export async function serverCheck(server: StreamServer, caPem: Buffer, channelId: string, report: Report) {
  const { http: hp, https: sp } = server.ports;
  const { hostname, addresses } = server.network;
  const lan = addresses[0];
  report.info(`HTTP ${hp}, HTTPS ${sp}; ${hostname}, ${addresses.join(', ') || 'no LAN address'}`);
  if (!report.ok(sp !== null, `HTTPS runs${server.httpsError ? ` (${server.httpsError})` : ''}`)) return;

  const status = async (url: string, init?: RequestInit) => {
    try {
      return (await get(url, { ...init, signal: AbortSignal.timeout(10_000) })).status;
    } catch (e) {
      return `${(e as Error).message} ${String((e as { cause?: { code?: string } }).cause?.code ?? '')}`.trim();
    }
  };

  // Dual stack: the same listener answers IPv4 and IPv6 (iOS reaches <hostname>.local over IPv6 link-local).
  const hosts = ['127.0.0.1', '[::1]', 'localhost', hostname, ...(lan ? [lan] : [])];
  for (const scheme of ['http', 'https'] as const)
    for (const h of hosts) {
      const s = await status(`${scheme}://${h}:${scheme === 'http' ? hp : sp}/ch/${channelId}/master.m3u8`);
      report.ok(s === 200, `${scheme}://${h}: master playlist → ${s}`);
    }

  // /ca: plain HTTP only, the public certificate only.
  const ca = await get(`http://${lan ?? '127.0.0.1'}:${hp}/ca`);
  report.ok(
    ca.status === 200 &&
      ca.headers.get('content-type') === 'application/x-x509-ca-cert' &&
      ca.body.equals(caPem) &&
      !ca.body.includes('PRIVATE KEY'),
    `/ca over HTTP serves rootCA.pem (${ca.body.length} bytes, ${ca.headers.get('content-type')})`,
  );
  const caOverTls = await status(`https://localhost:${sp}/ca`);
  report.ok(caOverTls === 404, `/ca over HTTPS → ${caOverTls}`);

  // The control API: this Mac only.
  if (lan) {
    for (const [scheme, port] of [
      ['http', hp],
      ['https', sp],
    ] as const) {
      const read = await status(`${scheme}://${lan}:${port}/api/ch/${channelId}/state`);
      const write = await status(`${scheme}://${lan}:${port}/api/ch/${channelId}/program-change`, { method: 'POST' });
      report.ok(read === 403 && write === 403, `control API via the LAN address (${scheme}) → ${read} / ${write}`);
    }
  } else report.info('no LAN address: the 403 check from another address is covered by the unit tests only');
  const local = await status(`https://localhost:${sp}/api/ch/${channelId}/state`);
  report.ok(local === 200, `control API via localhost (https) → ${local}`);

  // UTCTiming follows the request's scheme and host.
  for (const base of [`http://127.0.0.1:${hp}`, `https://localhost:${sp}`, ...(lan ? [`https://${lan}:${sp}`] : [])]) {
    const mpd = (await get(`${base}/ch/${channelId}/manifest.mpd`)).body.toString();
    report.ok(mpd.includes(`value="${base}/time"`), `MPD UTCTiming → ${base}/time`);
  }

  // The test page and its libraries come from the app.
  const page = (await get(`https://localhost:${sp}/player.html`)).body.toString();
  const external = [...page.matchAll(/(?:src|href)=["']?(https?:\/\/[^"'\s>]+)/g)].map((m) => m[1]);
  report.ok(external.length === 0, `test page references no external URLs ${JSON.stringify(external)}`);
  for (const name of Object.keys(PLAYER_LIBS)) {
    const r = await get(`https://localhost:${sp}/player/libs/${name}`);
    report.ok(
      r.status === 200 && r.body.length > 100_000,
      `player library ${name}: ${r.status}, ${r.body.length} bytes`,
    );
  }
}
