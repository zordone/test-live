// HTTPS certificates from the bundled mkcert: a local CA (created on first use, no password needed) and a server
// certificate for localhost, <hostname>.local and the Mac's current IPs, regenerated when those change.
//
// Trusting the CA is separate and only ever happens when the user asks for it:
//   - on this Mac: trustCa() adds it to the login keychain with "always trust" (`security add-trusted-cert`; macOS
//     asks for the user's password once). Trusted for this macOS user only, no admin rights needed. mkcert's own
//     `-install` isn't used: it needs `sudo`, i.e. a terminal.
//   - on phones: the server serves rootCA.pem at http://…/ca (see server.ts); iOS installs it as a profile.
// Tests use a temporary directory and never call trustCa().
import { execFile } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

export interface TlsMaterial {
  key: Buffer;
  cert: Buffer;
  /** The names and addresses the certificate covers. */
  hosts: string[];
}

/** Runs a command; rejects with its stderr on failure. Injectable so tests can check commands without running them. */
export type Runner = (file: string, args: string[], env?: NodeJS.ProcessEnv) => Promise<{ stdout: string }>;

const run: Runner = async (file, args, env) => {
  try {
    const { stdout } = await promisify(execFile)(file, args, { env: { ...process.env, ...env }, timeout: 120_000 });
    return { stdout };
  } catch (e) {
    const err = e as Error & { stderr?: string; code?: unknown };
    if (err.code === 'ENOENT') throw new Error(`${path.basename(file)} is missing: ${file}`, { cause: e });
    throw new Error(`${path.basename(file)} ${args[0] ?? ''} failed: ${(err.stderr || err.message).trim()}`, {
      cause: e,
    });
  }
};

/** Regenerate the server certificate this long before it expires (mkcert issues them for ~27 months). */
const RENEW_BEFORE_MS = 30 * 24 * 3600 * 1000;

/** Where `yarn engine` keeps its CA and certificate; the app uses <userData>/tls, the same folder (PLAN M4). */
export function defaultTlsDir(appName: string, home = os.homedir()): string {
  return path.join(home, 'Library', 'Application Support', appName, 'tls');
}

export interface CertManagerOptions {
  /** The bundled mkcert binary. */
  mkcert: string;
  /** Holds the CA (`ca/`, mkcert's CAROOT) and the server certificate. */
  dir: string;
  run?: Runner;
  /** How long trustCa()/untrustCa() wait for macOS to report the new trust state, and how often they look. */
  settle?: { timeoutMs: number; stepMs: number };
}

const SETTLE = { timeoutMs: 5000, stepMs: 250 };

export class CertManager {
  readonly caRoot: string;
  private readonly mkcert: string;
  private readonly certFile: string;
  private readonly keyFile: string;
  private readonly run: Runner;
  private readonly settle: { timeoutMs: number; stepMs: number };

  constructor(opts: CertManagerOptions) {
    this.mkcert = opts.mkcert;
    this.caRoot = path.join(opts.dir, 'ca');
    this.certFile = path.join(opts.dir, 'server-cert.pem');
    this.keyFile = path.join(opts.dir, 'server-key.pem');
    this.run = opts.run ?? run;
    this.settle = opts.settle ?? SETTLE;
  }

  get caFile(): string {
    return path.join(this.caRoot, 'rootCA.pem');
  }

  /** The public CA certificate (never the key), or null before the first certificate was generated. */
  caPem(): Buffer | null {
    try {
      return fs.readFileSync(this.caFile);
    } catch {
      return null;
    }
  }

  /** The CA's name as devices show it, e.g. "mkcert zord@Zords-MacBook-Pro.local". */
  caName(): string | null {
    const pem = this.caPem();
    if (!pem) return null;
    return /CN=([^\n]+)/.exec(new X509Certificate(pem).subject)?.[1] ?? null;
  }

  /**
   * The server certificate for `hosts`, reused while it covers exactly those hosts, is signed by the current CA and
   * isn't about to expire; otherwise regenerated with mkcert (which creates the CA on first use).
   */
  async ensureCert(hosts: string[], now = Date.now()): Promise<TlsMaterial> {
    const current = this.read();
    if (current && this.fits(current, hosts, now)) return current;
    fs.mkdirSync(this.caRoot, { recursive: true, mode: 0o700 });
    const tmpCert = `${this.certFile}.tmp`;
    const tmpKey = `${this.keyFile}.tmp`;
    await this.run(this.mkcert, ['-cert-file', tmpCert, '-key-file', tmpKey, ...hosts], { CAROOT: this.caRoot });
    fs.renameSync(tmpKey, this.keyFile);
    fs.renameSync(tmpCert, this.certFile);
    const made = this.read();
    if (!made) throw new Error('mkcert did not produce a certificate');
    return made;
  }

  private read(): TlsMaterial | null {
    try {
      const cert = fs.readFileSync(this.certFile);
      const key = fs.readFileSync(this.keyFile);
      return { cert, key, hosts: certificateHosts(new X509Certificate(cert)) };
    } catch {
      return null;
    }
  }

  private fits(m: TlsMaterial, hosts: string[], now: number): boolean {
    const want = new Set(hosts.map(normaliseHost));
    if (want.size !== m.hosts.length || !m.hosts.every((h) => want.has(h))) return false;
    const x = new X509Certificate(m.cert);
    if (Date.parse(x.validTo) - now < RENEW_BEFORE_MS) return false;
    const ca = this.caPem();
    return ca !== null && x.verify(new X509Certificate(ca).publicKey);
  }

  /** Whether macOS trusts the CA for this user (the system's certificate evaluation). Read-only. */
  async isCaTrusted(): Promise<boolean> {
    if (!this.caPem()) return false;
    try {
      await this.run('/usr/bin/security', ['verify-cert', '-c', this.caFile]);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Trusts the CA for this macOS user (login keychain). macOS asks for the user's password. Only on user request.
   * Resolves with the trust state once macOS reports it.
   */
  async trustCa(): Promise<boolean> {
    if (!this.caPem()) throw new Error('no CA yet: generate a certificate first');
    await this.run('/usr/bin/security', ['add-trusted-cert', '-r', 'trustRoot', '-k', loginKeychain(), this.caFile]);
    return this.settled(true);
  }

  /** Undoes trustCa(): removes the trust setting and the certificate from the login keychain. Resolves like trustCa. */
  async untrustCa(): Promise<boolean> {
    const pem = this.caPem();
    if (!pem) return false;
    await this.run('/usr/bin/security', ['remove-trusted-cert', this.caFile]);
    const sha1 = new X509Certificate(pem).fingerprint.replaceAll(':', '');
    await this.run('/usr/bin/security', ['delete-certificate', '-Z', sha1, loginKeychain()]);
    return this.settled(false);
  }

  /**
   * macOS's trust daemon (trustd) picks up a trust-settings change a moment after `security` returns: checking at
   * once can still see the old state. Waits until the check reports `want` or the timeout passes; returns the state.
   */
  private async settled(want: boolean): Promise<boolean> {
    const end = Date.now() + this.settle.timeoutMs;
    for (;;) {
      const trusted = await this.isCaTrusted();
      if (trusted === want || Date.now() >= end) return trusted;
      await new Promise((r) => setTimeout(r, this.settle.stepMs));
    }
  }
}

function loginKeychain(): string {
  return path.join(os.homedir(), 'Library', 'Keychains', 'login.keychain-db');
}

/** `::1` and `0:0:0:0:0:0:0:1` alike, as X509Certificate spells IPv6 SANs out in full. */
function normaliseHost(h: string): string {
  return h.includes(':') ? new URL(`http://[${h}]`).hostname.slice(1, -1) : h.toLowerCase();
}

function certificateHosts(x: X509Certificate): string[] {
  return (x.subjectAltName ?? '')
    .split(', ')
    .map((s) => /^(?:DNS|IP Address):(.+)$/.exec(s)?.[1])
    .filter((h): h is string => !!h)
    .map(normaliseHost);
}
