// The stream server on real sockets: dual stack, port fallback, HTTPS with a temporary CA (never installed anywhere:
// Node trusts it through tls.setDefaultCACertificates in this test process only), /ca, the test page.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CertManager } from './certs.ts';
import { Engine } from './engine.ts';
import { lanAddresses, type NetworkInfo } from './net.ts';
import { devPlayerAssets } from './player-assets.ts';
import { StreamServer } from './server.ts';
import { FFMPEG, MKCERT, REPO_ROOT } from './test-support.ts';
import { defaultPreset } from '../shared/channel-preset.ts';

let engine: Engine;
let server: StreamServer;
let certs: CertManager;
let tlsDir: string;
let info: NetworkInfo = { hostname: 'test-mac.local', addresses: ['192.0.2.10'] };
const changes: NetworkInfo[] = [];
const logs: string[] = [];

/** A free port with a few free ones after it (for the fallback tests). */
async function freeRun(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen({ host: '::', port: 0 }, r));
  const port = (s.address() as net.AddressInfo).port;
  await new Promise((r) => s.close(r));
  return port;
}
const hold = (host: string, port: number) =>
  new Promise<net.Server>((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen({ host, port }, () => resolve(s));
  });

beforeAll(async () => {
  engine = await Engine.create({ ffmpeg: FFMPEG, log: () => {} });
  await engine.startChannel({ ...defaultPreset('one', 'One'), segmentDuration: 2, renditions: ['360p'] });
  tlsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-server-'));
  certs = new CertManager({ mkcert: MKCERT, dir: tlsDir });
  server = await StreamServer.start({
    engine,
    ports: { http: 0, https: 0 },
    certs,
    network: () => info,
    watchMs: 0,
    player: devPlayerAssets(REPO_ROOT),
    onNetworkChange: (i) => changes.push(i),
    log: (m) => logs.push(m),
  });
  tls.setDefaultCACertificates([...tls.getCACertificates('default'), certs.caPem()!.toString()]);
});
afterAll(async () => {
  await server.close();
  engine.close();
  fs.rmSync(tlsDir, { recursive: true, force: true });
});

const http = (p: string, host = '127.0.0.1') => `http://${host}:${server.ports.http}${p}`;
const https = (p: string, host = 'localhost') => `https://${host}:${server.ports.https}${p}`;

describe('StreamServer', () => {
  it('serves HTTP and HTTPS on IPv4 and IPv6', async () => {
    expect(server.ports.https).not.toBeNull();
    expect(server.httpsError).toBeNull();
    for (const url of [
      http('/time'),
      http('/time', '[::1]'),
      https('/time'),
      https('/time', '127.0.0.1'),
      https('/time', '[::1]'),
    ]) {
      const r = await fetch(url);
      expect(r.status, url).toBe(200);
    }
    expect(server.requests.time.http).toBeGreaterThanOrEqual(2);
    expect(server.requests.time.https).toBeGreaterThanOrEqual(3);
  });

  it('builds the DASH UTCTiming URL from the request scheme and host', async () => {
    const plain = await (await fetch(http('/ch/one/manifest.mpd'))).text();
    expect(plain).toContain(`value="http://127.0.0.1:${server.ports.http}/time"`);
    const secure = await (await fetch(https('/ch/one/manifest.mpd'))).text();
    expect(secure).toContain(`value="https://localhost:${server.ports.https}/time"`);
  });

  it('serves the CA over plain HTTP only, and never its key', async () => {
    const r = await fetch(http('/ca'));
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('application/x-x509-ca-cert');
    const body = await r.text();
    expect(body).toBe(certs.caPem()!.toString());
    expect(body).not.toContain('PRIVATE KEY');
    expect((await fetch(https('/ca'))).status).toBe(404);
  });

  it('serves the test page and the bundled player libraries (revalidated with ETag)', async () => {
    const root = await fetch(http('/'), { redirect: 'manual' });
    expect(root.status).toBe(302);
    expect(root.headers.get('location')).toBe('/player.html');
    const page = await fetch(http('/player.html'));
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await page.text();
    for (const lib of ['hls.min.js', 'shaka-player.compiled.js', 'dash4.all.min.js', 'dash5.all.min.js']) {
      expect(html).toContain(`/player/libs/${lib}`);
      const r = await fetch(https(`/player/libs/${lib}`));
      expect(r.status, lib).toBe(200);
      expect(r.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
      expect((await r.arrayBuffer()).byteLength).toBeGreaterThan(100_000);
      const etag = r.headers.get('etag')!;
      expect((await fetch(https(`/player/libs/${lib}`), { headers: { 'If-None-Match': etag } })).status).toBe(304);
    }
    expect(html).not.toMatch(/https?:\/\/(cdn|unpkg|ajax)/);
    expect((await fetch(http('/player/libs/other.js'))).status).toBe(404);
  });

  it('lists running channels publicly, for the test page', async () => {
    expect(await (await fetch(http('/channels.json'))).json()).toEqual([{ id: 'one', name: 'One', status: 'live' }]);
  });

  const lan = lanAddresses()[0];
  it.skipIf(!lan)('answers the control API from a non-loopback address with 403, streams with 200', async () => {
    // Connecting to the Mac's own LAN address makes that the remote address: not loopback.
    expect((await fetch(http('/api/channels', lan))).status).toBe(403);
    expect((await fetch(http('/api/ch/one/end', lan), { method: 'POST' })).status).toBe(403);
    expect((await fetch(http('/ch/one/master.m3u8', lan))).status).toBe(200);
    expect((await fetch(http('/api/channels'))).status).toBe(200);
  });

  it('renews the certificate and reports the new URLs when the network changes', async () => {
    expect(await server.refreshNetwork()).toBe(false);
    info = { hostname: 'test-mac.local', addresses: ['192.0.2.77'] };
    expect(await server.refreshNetwork()).toBe(true);
    expect(changes.at(-1)).toEqual(info);
    expect(server.urls().https?.network).toEqual([
      `https://test-mac.local:${server.ports.https}`,
      `https://192.0.2.77:${server.ports.https}`,
    ]);
    const sans = await new Promise<string>((resolve, reject) => {
      const s = tls.connect({ host: '127.0.0.1', port: server.ports.https!, servername: 'localhost' }, () => {
        resolve(s.getPeerX509Certificate()?.subjectAltName ?? '');
        s.end();
      });
      s.once('error', reject);
    });
    expect(sans).toContain('IP Address:192.0.2.77');
    expect(sans).not.toContain('192.0.2.10');
  });
});

describe('StreamServer ports', () => {
  it('falls back to the next free port, and HTTPS never takes the HTTP port', async () => {
    const p = await freeRun();
    const blocker = await hold('127.0.0.1', p); // only on IPv4 loopback: a plain `::` bind would still succeed
    const log: string[] = [];
    try {
      const s = await StreamServer.start({
        engine,
        ports: { http: p, https: p + 1 },
        certs,
        network: () => info,
        watchMs: 0,
        log: (m) => log.push(m),
      });
      try {
        expect(s.ports.http).toBeGreaterThan(p);
        expect(s.ports.https).toBeGreaterThan(s.ports.http);
        expect(log[0]).toBe(`port ${p} is taken: HTTP uses ${s.ports.http}`);
        expect((await fetch(`http://localhost:${s.ports.http}/time`)).status).toBe(200);
      } finally {
        await s.close();
      }
    } finally {
      blocker.close();
    }
  });

  it('fails clearly when no port in the range is free', async () => {
    const p = await freeRun();
    const blocker = await hold('::', p);
    try {
      await expect(
        StreamServer.start({ engine, ports: { http: p, https: 0 }, portTries: 1, watchMs: 0, log: () => {} }),
      ).rejects.toThrow(`No free port between ${p} and ${p}.`);
    } finally {
      blocker.close();
    }
  });

  it('runs HTTP only when the certificate cannot be made', async () => {
    const broken = new CertManager({ mkcert: '/nonexistent/mkcert', dir: path.join(tlsDir, 'broken') });
    const s = await StreamServer.start({
      engine,
      ports: { http: 0, https: 0 },
      certs: broken,
      network: () => info,
      watchMs: 0,
      log: () => {},
    });
    try {
      expect(s.ports.https).toBeNull();
      expect(s.httpsError).toMatch(/Could not create the HTTPS certificate/);
      expect(s.urls().https).toBeNull();
      expect((await fetch(`http://127.0.0.1:${s.ports.http}/ca`)).status).toBe(404);
    } finally {
      await s.close();
    }
  });
});
