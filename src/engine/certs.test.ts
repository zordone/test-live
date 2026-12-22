// Uses the real mkcert from vendor/ in a temporary directory. Nothing is ever added to a keychain: the trust commands
// are checked through an injected runner.
import { X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CertManager, defaultTlsDir, type Runner } from './certs.ts';
import { MKCERT } from './test-support.ts';

const dirs: string[] = [];
const tempDir = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-certs-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

const sans = (pem: Buffer) => new X509Certificate(pem).subjectAltName;

describe('CertManager', () => {
  const hosts = ['localhost', '127.0.0.1', '::1', 'test-mac.local', '192.168.1.20'];

  it('creates the CA and a certificate for the hosts, signed by that CA', async () => {
    const certs = new CertManager({ mkcert: MKCERT, dir: tempDir() });
    expect(certs.caPem()).toBeNull();
    const tls = await certs.ensureCert(hosts);
    const ca = new X509Certificate(certs.caPem()!);
    expect(ca.ca).toBe(true);
    expect(certs.caName()).toMatch(/^mkcert .+@.+$/);
    expect(new X509Certificate(tls.cert).verify(ca.publicKey)).toBe(true);
    // mkcert lists DNS names before IPs.
    expect(sans(tls.cert)).toBe(
      'DNS:localhost, DNS:test-mac.local, IP Address:127.0.0.1, IP Address:0:0:0:0:0:0:0:1, IP Address:192.168.1.20',
    );
    expect(tls.key.toString()).toContain('PRIVATE KEY');
    // The CA key stays private to the user.
    expect(fs.statSync(path.join(certs.caRoot, 'rootCA-key.pem')).mode & 0o077).toBe(0);
  });

  it('reuses the certificate for the same hosts (any order) and renews it when they change', async () => {
    const certs = new CertManager({ mkcert: MKCERT, dir: tempDir() });
    const a = await certs.ensureCert(hosts);
    const b = await certs.ensureCert([...hosts].reverse());
    expect(b.cert.equals(a.cert)).toBe(true);
    const c = await certs.ensureCert([...hosts.slice(0, 4), '10.0.0.7']);
    expect(c.cert.equals(a.cert)).toBe(false);
    expect(sans(c.cert)).toContain('IP Address:10.0.0.7');
    expect(sans(c.cert)).not.toContain('192.168.1.20');
    // Same CA throughout.
    expect(new X509Certificate(c.cert).verify(new X509Certificate(certs.caPem()!).publicKey)).toBe(true);
  });

  it('renews a certificate that is about to expire', async () => {
    const certs = new CertManager({ mkcert: MKCERT, dir: tempDir() });
    const a = await certs.ensureCert(hosts);
    const expires = Date.parse(new X509Certificate(a.cert).validTo);
    const b = await certs.ensureCert(hosts, expires - 10 * 24 * 3600 * 1000);
    expect(b.cert.equals(a.cert)).toBe(false);
  });

  it('reports a fresh CA as not trusted (read-only check)', async () => {
    const certs = new CertManager({ mkcert: MKCERT, dir: tempDir() });
    expect(await certs.isCaTrusted()).toBe(false); // no CA yet
    await certs.ensureCert(hosts);
    expect(await certs.isCaTrusted()).toBe(false);
  });

  it('trusts the CA in the login keychain for this user, and can undo it (commands only)', async () => {
    const dir = tempDir();
    await new CertManager({ mkcert: MKCERT, dir }).ensureCert(hosts);
    const calls: string[][] = [];
    let trusted = false;
    const fake: Runner = (file, args) => {
      if (args[0] === 'verify-cert') return trusted ? Promise.resolve({ stdout: '' }) : Promise.reject(new Error('no'));
      calls.push([file, ...args]);
      if (args[0] === 'add-trusted-cert') trusted = true;
      if (args[0] === 'delete-certificate') trusted = false;
      return Promise.resolve({ stdout: '' });
    };
    const certs = new CertManager({ mkcert: MKCERT, dir, run: fake });
    expect(await certs.trustCa()).toBe(true);
    expect(await certs.untrustCa()).toBe(false);
    const keychain = path.join(os.homedir(), 'Library', 'Keychains', 'login.keychain-db');
    const ca = path.join(dir, 'ca', 'rootCA.pem');
    expect(calls[0]).toEqual(['/usr/bin/security', 'add-trusted-cert', '-r', 'trustRoot', '-k', keychain, ca]);
    expect(calls[1]).toEqual(['/usr/bin/security', 'remove-trusted-cert', ca]);
    expect(calls[2]?.slice(0, 3)).toEqual(['/usr/bin/security', 'delete-certificate', '-Z']);
    expect(calls[2]?.[3]).toMatch(/^[0-9A-F]{40}$/);
  });

  it('waits for macOS to report the new trust state (trustd applies it a moment later)', async () => {
    const dir = tempDir();
    await new CertManager({ mkcert: MKCERT, dir }).ensureCert(hosts);
    let verifies = 0;
    let trustedAfter = Infinity;
    const fake: Runner = (_file, args) => {
      if (args[0] === 'add-trusted-cert') trustedAfter = verifies + 3; // the third check sees it
      if (args[0] === 'remove-trusted-cert') trustedAfter = Infinity;
      if (args[0] !== 'verify-cert') return Promise.resolve({ stdout: '' });
      return ++verifies >= trustedAfter ? Promise.resolve({ stdout: '' }) : Promise.reject(new Error('not trusted'));
    };
    const certs = new CertManager({ mkcert: MKCERT, dir, run: fake, settle: { timeoutMs: 2000, stepMs: 1 } });
    expect(await certs.trustCa()).toBe(true);
    expect(verifies).toBe(3);
    expect(await certs.untrustCa()).toBe(false);
    // A state that never comes: gives up after the timeout and reports what it sees.
    const stuck = new CertManager({
      mkcert: MKCERT,
      dir,
      run: (_f, args) =>
        args[0] === 'verify-cert' ? Promise.reject(new Error('no')) : Promise.resolve({ stdout: '' }),
      settle: { timeoutMs: 20, stepMs: 5 },
    });
    expect(await stuck.trustCa()).toBe(false);
  });

  it('refuses to trust before a CA exists', async () => {
    const certs = new CertManager({ mkcert: MKCERT, dir: tempDir(), run: () => Promise.resolve({ stdout: '' }) });
    await expect(certs.trustCa()).rejects.toThrow('no CA yet');
  });

  it('says what failed when mkcert is missing', async () => {
    const certs = new CertManager({ mkcert: '/nonexistent/mkcert', dir: tempDir() });
    await expect(certs.ensureCert(hosts)).rejects.toThrow(/mkcert/);
  });

  it('keeps its files where the app keeps its data', () => {
    expect(defaultTlsDir('Test Live', '/Users/x')).toBe('/Users/x/Library/Application Support/Test Live/tls');
  });
});
