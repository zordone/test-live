// Network helpers for the stream server: loopback checks, the Mac's names and addresses, and free-port probing.
import { execFileSync } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';

/** True for 127.0.0.0/8, ::1 and IPv4-mapped loopback (`::ffff:127.0.0.1`). */
export function isLoopback(address: string | undefined): boolean {
  if (!address) return false;
  const a = address.replace(/^::ffff:/i, '');
  return a === '::1' || (net.isIPv4(a) && a.startsWith('127.'));
}

/**
 * The Mac's Bonjour name, e.g. `Zords-MacBook-Pro.local`: what phones resolve over mDNS. `scutil --get LocalHostName`
 * is the authoritative source; `os.hostname()` can be a DHCP-assigned or stale name.
 */
export function localHostName(): string {
  try {
    const name = execFileSync('/usr/sbin/scutil', ['--get', 'LocalHostName'], { encoding: 'utf8', timeout: 2000 });
    if (name.trim()) return `${name.trim()}.local`;
  } catch {
    // Not macOS, or no LocalHostName set: fall back below.
  }
  return `${os.hostname().replace(/\.local$/, '')}.local`;
}

type Interfaces = ReturnType<typeof os.networkInterfaces>;

/**
 * The Mac's IPv4 addresses that other devices can reach, Wi-Fi/Ethernet (`en*`) first. IPv6 is left out on purpose:
 * global IPv6 addresses rotate (privacy addresses), which would regenerate the certificate for nothing, and phones
 * that reach the Mac over IPv6 do so through the `.local` name.
 */
export function lanAddresses(ifaces: Interfaces = os.networkInterfaces()): string[] {
  const out: { name: string; address: string }[] = [];
  for (const [name, list] of Object.entries(ifaces))
    for (const i of list ?? []) if (i.family === 'IPv4' && !i.internal) out.push({ name, address: i.address });
  out.sort((a, b) => Number(b.name.startsWith('en')) - Number(a.name.startsWith('en')) || a.name.localeCompare(b.name));
  return [...new Set(out.map((x) => x.address))];
}

export interface NetworkInfo {
  /** `<LocalHostName>.local` */
  hostname: string;
  /** Reachable IPv4 addresses, the primary (Wi-Fi/Ethernet) one first. */
  addresses: string[];
}

export function networkInfo(): NetworkInfo {
  return { hostname: localHostName(), addresses: lanAddresses() };
}

/** Names and addresses the HTTPS certificate covers. */
export function certHosts(info: NetworkInfo): string[] {
  return ['localhost', '127.0.0.1', '::1', info.hostname, ...info.addresses];
}

function canBind(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', (e: NodeJS.ErrnoException) =>
      // No IPv6 on this Mac: that family can't conflict.
      resolve(e.code === 'EAFNOSUPPORT' || e.code === 'EADDRNOTAVAIL'),
    );
    s.listen({ host, port, exclusive: true }, () => s.close(() => resolve(true)));
  });
}

/**
 * Whether nothing else listens on `port`. Binding the dual-stack `::` succeeds on macOS even while another process
 * holds the port on 127.0.0.1, 0.0.0.0 or ::1 (and would then get the localhost traffic), so each is probed.
 */
export async function isPortFree(port: number): Promise<boolean> {
  for (const host of ['127.0.0.1', '0.0.0.0', '::1', '::']) if (!(await canBind(host, port))) return false;
  return true;
}
