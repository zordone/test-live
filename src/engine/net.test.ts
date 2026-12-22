import net from 'node:net';
import type os from 'node:os';
import { describe, expect, it } from 'vitest';
import { certHosts, isLoopback, isPortFree, lanAddresses, localHostName } from './net.ts';

const iface = (address: string, family: 'IPv4' | 'IPv6', internal = false) =>
  ({ address, family, internal, netmask: '', mac: '', cidr: null, scopeid: 0 }) as os.NetworkInterfaceInfo;

describe('isLoopback', () => {
  it('accepts IPv4 and IPv6 loopback, also IPv4-mapped', () => {
    for (const a of ['127.0.0.1', '127.1.2.3', '::1', '::ffff:127.0.0.1', '::FFFF:127.0.0.1'])
      expect(isLoopback(a)).toBe(true);
  });
  it('rejects everything else', () => {
    for (const a of ['192.168.1.5', '::ffff:192.168.1.5', 'fe80::1', '10.0.0.1', '0.0.0.0', '::', '', undefined])
      expect(isLoopback(a)).toBe(false);
  });
});

describe('lanAddresses', () => {
  it('lists reachable IPv4 addresses, Wi-Fi/Ethernet first, without loopback or IPv6', () => {
    const ifaces = {
      lo0: [iface('127.0.0.1', 'IPv4', true), iface('::1', 'IPv6', true)],
      bridge100: [iface('192.168.64.1', 'IPv4')],
      en0: [iface('fe80::1', 'IPv6'), iface('2001:db8::5', 'IPv6'), iface('192.168.1.20', 'IPv4')],
      utun3: [iface('10.8.0.2', 'IPv4')],
    };
    expect(lanAddresses(ifaces)).toEqual(['192.168.1.20', '192.168.64.1', '10.8.0.2']);
  });
});

describe('certHosts', () => {
  it('covers localhost, the .local name and every address', () => {
    expect(certHosts({ hostname: 'mac.local', addresses: ['192.168.1.20'] })).toEqual([
      'localhost',
      '127.0.0.1',
      '::1',
      'mac.local',
      '192.168.1.20',
    ]);
  });
});

describe('localHostName', () => {
  it('ends in .local', () => {
    expect(localHostName()).toMatch(/^[^.]+\.local$/);
  });
});

describe('isPortFree', () => {
  const hold = (host: string) =>
    new Promise<net.Server>((resolve) => {
      const s = net.createServer();
      s.listen({ host, port: 0 }, () => resolve(s));
    });
  const portOf = (s: net.Server) => (s.address() as net.AddressInfo).port;

  // On macOS a dual-stack `::` bind succeeds next to a listener on any of these, and would steal its traffic.
  for (const host of ['127.0.0.1', '0.0.0.0', '::1', '::'])
    it(`sees a port held on ${host}`, async () => {
      const s = await hold(host);
      try {
        expect(await isPortFree(portOf(s))).toBe(false);
      } finally {
        s.close();
      }
    });

  it('says a released port is free', async () => {
    const s = await hold('::');
    const port = portOf(s);
    await new Promise((r) => s.close(r));
    expect(await isPortFree(port)).toBe(true);
  });
});
