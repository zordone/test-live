// The stream server: the engine's handler on two dual-stack listeners (HTTP 7357, HTTPS 7358 by default, the next free
// port when one is taken), plus what only the server knows about: /ca (the local CA, plain HTTP only), the test page
// (/player.html) with its bundled player libraries, and the HTTPS certificate, renewed when the Mac's addresses change.
// No Electron: `yarn engine`, the integration checks and the app all use it.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { Server } from 'node:net';
import type { CertManager } from './certs.ts';
import type { Engine } from './engine.ts';
import { CONTENT_TYPES, createHandler, requestScheme, send, type Fallback, type RequestStats } from './http.ts';
import { certHosts, isPortFree, networkInfo, type NetworkInfo } from './net.ts';
import type { PlayerAssets } from './player-assets.ts';
import { DEFAULT_PORTS } from '../shared/app-info.ts';

export interface StreamServerOptions {
  engine: Engine;
  /** Preferred ports (0 = any free port). When one is taken, the next free one is used. */
  ports?: { http: number; https: number };
  /** How many ports to try, counting from the preferred one. */
  portTries?: number;
  /** Enables HTTPS and /ca. Without it (or when the certificate can't be made) only HTTP runs. */
  certs?: CertManager;
  /** The Mac's name and addresses. Injectable for tests. */
  network?: () => NetworkInfo;
  /** How often to look for network changes. */
  watchMs?: number;
  /** Serves /player.html and /player/libs/*. */
  player?: PlayerAssets;
  /** After the network changed: the URLs differ and the certificate was renewed. */
  onNetworkChange?: (info: NetworkInfo) => void;
  log?: (message: string) => void;
}

export interface Urls {
  /** This Mac. */
  local: string;
  /** Other devices: `<hostname>.local` first, then each IP. */
  network: string[];
}

const PORT_TRIES = 20;

/** No free port in the range the server tries (the preferred port and the ones after it). */
export class NoFreePortError extends Error {
  readonly from: number;
  readonly to: number;
  constructor(from: number, to: number) {
    super(`No free port between ${from} and ${to}.`);
    this.name = 'NoFreePortError';
    this.from = from;
    this.to = to;
  }
}
const WATCH_MS = 5000;

export class StreamServer {
  readonly ports: { http: number; https: number | null };
  readonly requests: RequestStats;
  /** Why HTTPS isn't running, if it isn't (no certs configured, or mkcert failed). */
  readonly httpsError: string | null;
  /**
   * Why the certificate couldn't be renewed after the network changed, if it couldn't: HTTPS runs on, but devices on a
   * new address get a certificate warning. Cleared by the next successful renewal.
   */
  certError: string | null = null;
  private info: NetworkInfo;
  private readonly httpServer: http.Server;
  private readonly httpsServer: https.Server | null;
  private readonly opts: StreamServerOptions;
  private readonly timer: NodeJS.Timeout | null;
  private refreshing: Promise<boolean> | null = null;

  private constructor(init: {
    opts: StreamServerOptions;
    info: NetworkInfo;
    requests: RequestStats;
    httpServer: http.Server;
    httpsServer: https.Server | null;
    ports: { http: number; https: number | null };
    httpsError: string | null;
  }) {
    this.opts = init.opts;
    this.info = init.info;
    this.requests = init.requests;
    this.httpServer = init.httpServer;
    this.httpsServer = init.httpsServer;
    this.ports = init.ports;
    this.httpsError = init.httpsError;
    const watchMs = init.opts.watchMs ?? WATCH_MS;
    this.timer = watchMs > 0 ? setInterval(() => void this.refreshNetwork(), watchMs).unref() : null;
  }

  static async start(opts: StreamServerOptions): Promise<StreamServer> {
    const log = opts.log ?? ((m: string) => console.log(m));
    const getInfo = opts.network ?? networkInfo;
    const info = getInfo();
    const preferred = opts.ports ?? DEFAULT_PORTS;
    const tries = opts.portTries ?? PORT_TRIES;
    const requests: RequestStats = { time: { http: 0, https: 0 } };
    const statics = staticRoutes(opts);
    const handler = createHandler(opts.engine, { fallback: statics, stats: requests });

    let tls: { key: Buffer; cert: Buffer } | null = null;
    let httpsError: string | null = opts.certs ? null : 'HTTPS is not configured';
    if (opts.certs) {
      try {
        tls = await opts.certs.ensureCert(certHosts(info));
      } catch (e) {
        httpsError = `Could not create the HTTPS certificate: ${(e as Error).message}`;
        log(httpsError);
      }
    }

    const httpServer = http.createServer(handler);
    const httpPort = await listenFrom(httpServer, preferred.http, tries, new Set());
    let httpsServer: https.Server | null = null;
    let httpsPort: number | null = null;
    if (tls) {
      httpsServer = https.createServer({ key: tls.key, cert: tls.cert }, handler);
      try {
        httpsPort = await listenFrom(httpsServer, preferred.https, tries, new Set([httpPort]));
      } catch (e) {
        httpServer.close();
        throw e;
      }
    }
    for (const [name, wanted, got] of [
      ['HTTP', preferred.http, httpPort],
      ['HTTPS', preferred.https, httpsPort],
    ] as const)
      if (got !== null && wanted !== 0 && got !== wanted) log(`port ${wanted} is taken: ${name} uses ${got}`);

    return new StreamServer({
      opts,
      info,
      requests,
      httpServer,
      httpsServer,
      ports: { http: httpPort, https: httpsPort },
      httpsError,
    });
  }

  get network(): NetworkInfo {
    return this.info;
  }

  /** Stream base URLs per scheme (https: null when HTTPS isn't running). */
  urls(): { http: Urls; https: Urls | null } {
    const make = (scheme: string, port: number): Urls => ({
      local: `${scheme}://localhost:${port}`,
      network: [this.info.hostname, ...this.info.addresses].map((h) => `${scheme}://${h}:${port}`),
    });
    return {
      http: make('http', this.ports.http),
      https: this.ports.https === null ? null : make('https', this.ports.https),
    };
  }

  /**
   * Looks for a changed hostname or address set; when changed, renews the certificate (new SANs) and swaps it into
   * the running HTTPS server, then calls onNetworkChange. Runs every `watchMs`; returns whether anything changed.
   */
  refreshNetwork(): Promise<boolean> {
    this.refreshing ??= this.doRefresh().finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  private async doRefresh(): Promise<boolean> {
    const info = (this.opts.network ?? networkInfo)();
    const same =
      info.hostname === this.info.hostname &&
      info.addresses.length === this.info.addresses.length &&
      info.addresses.every((a, i) => a === this.info.addresses[i]);
    if (same) return false;
    this.info = info;
    const log = this.opts.log ?? console.log;
    log(`network changed: ${[info.hostname, ...info.addresses].join(', ')}`);
    if (this.opts.certs && this.httpsServer) {
      try {
        const tls = await this.opts.certs.ensureCert(certHosts(info));
        this.httpsServer.setSecureContext({ key: tls.key, cert: tls.cert });
        this.certError = null;
      } catch (e) {
        this.certError = `Could not renew the HTTPS certificate for the new network: ${(e as Error).message}`;
        log(this.certError);
      }
    }
    this.opts.onNetworkChange?.(info);
    return true;
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    const servers: Server[] = this.httpsServer ? [this.httpServer, this.httpsServer] : [this.httpServer];
    await Promise.all(
      servers.map(
        (s) =>
          new Promise<void>((resolve) => {
            s.close(() => resolve());
            (s as http.Server).closeAllConnections();
          }),
      ),
    );
  }
}

/** Listens on the dual-stack `::` (IPv4 too); without IPv6 on the Mac, on 0.0.0.0. */
function listen(server: Server, port: number): Promise<number> {
  const attempt = (host: string) =>
    new Promise<number>((resolve, reject) => {
      const onError = (e: Error) => reject(e);
      server.once('error', onError);
      server.listen({ host, port, ipv6Only: false }, () => {
        server.off('error', onError);
        const addr = server.address();
        resolve(typeof addr === 'object' && addr ? addr.port : port);
      });
    });
  return attempt('::').catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'EAFNOSUPPORT' || e.code === 'EADDRNOTAVAIL') return attempt('0.0.0.0');
    throw e;
  });
}

/** The first free port from `start` on (skipping `avoid`); port 0 lets the OS pick. */
async function listenFrom(server: Server, start: number, tries: number, avoid: Set<number>): Promise<number> {
  if (start === 0) return listen(server, 0);
  for (let port = start; port < start + tries && port <= 65535; port++) {
    if (avoid.has(port) || !(await isPortFree(port))) continue;
    try {
      return await listen(server, port);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e;
    }
  }
  throw new NoFreePortError(start, Math.min(start + tries - 1, 65535));
}

/** /ca, / and the test page with its libraries. Everything else falls through to the handler's 404. */
function staticRoutes(opts: StreamServerOptions): Fallback {
  const libCache = new Map<string, { body: Buffer; etag: string }>();
  return (req, res, url) => {
    const p = url.pathname;
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') return false;

    if (p === '/ca') {
      // Plain HTTP only: before a device trusts the CA, HTTPS can only show it a certificate warning.
      if (requestScheme(req) === 'https') {
        send(res, 404, 'The CA certificate is only served over plain HTTP (http://…/ca).');
        return true;
      }
      const pem = opts.certs?.caPem();
      if (!pem) send(res, 404, 'No CA yet: HTTPS is not set up.');
      else send(res, 200, pem, CONTENT_TYPES.caCert);
      return true;
    }

    if (!opts.player) return false;
    if (p === '/') {
      res.writeHead(302, { Location: '/player.html', 'Cache-Control': 'no-store' });
      res.end();
      return true;
    }
    if (p === '/player.html') {
      const page = readOrNull(opts.player.page);
      if (!page) send(res, 500, `Test page missing: ${opts.player.page}`);
      else send(res, 200, page, CONTENT_TYPES.html);
      return true;
    }
    const m = /^\/player\/libs\/([\w.-]+)$/.exec(p);
    if (m) {
      const name = m[1]!;
      const file = opts.player.libs[name];
      if (!file) return false;
      let lib = libCache.get(name);
      if (!lib) {
        const body = readOrNull(file);
        if (!body) {
          send(res, 500, `Player library missing: ${file} (run \`yarn install\`)`);
          return true;
        }
        lib = { body, etag: `"${createHash('sha256').update(body).digest('base64url').slice(0, 22)}"` };
        libCache.set(name, lib);
      }
      // Pinned files that only change with an app update: revalidate, mostly answered with 304.
      const headers = { ETag: lib.etag, 'Cache-Control': 'no-cache' };
      if (req.headers['if-none-match'] === lib.etag) {
        res.writeHead(304, headers);
        res.end();
      } else send(res, 200, lib.body, CONTENT_TYPES.js, headers);
      return true;
    }
    return false;
  };
}

function readOrNull(file: string): Buffer | null {
  try {
    return fs.readFileSync(file);
  } catch {
    return null;
  }
}
