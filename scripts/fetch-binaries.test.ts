import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Artifact, ChecksumError, fetchBinaries } from './fetch-binaries.ts';

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

const TOOL = Buffer.from('#!/bin/sh\necho tool\n');
let zip: Buffer;
let server: Server;
let base: string;
let requests: string[];
let work: string;
let vendor: string;

beforeAll(async () => {
  work = await mkdtemp(path.join(os.tmpdir(), 'fetch-binaries-test-'));
  // A zip with the binary at its root, like the martin-riedl.de FFmpeg zips.
  const src = path.join(work, 'zip-src');
  await mkdir(src);
  await writeFile(path.join(src, 'zipped'), TOOL);
  await promisify(execFile)('/usr/bin/ditto', ['-c', '-k', src, path.join(work, 'tool.zip')]);
  zip = await readFile(path.join(work, 'tool.zip'));

  server = createServer((req, res) => {
    requests.push(req.url ?? '');
    const body = req.url === '/tool' ? TOOL : req.url === '/tool.zip' ? zip : undefined;
    res.writeHead(body ? 200 : 404).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.close();
  await rm(work, { recursive: true, force: true });
});

beforeEach(async () => {
  requests = [];
  vendor = await mkdtemp(path.join(work, 'vendor-'));
});

const binary = (sha = sha256(TOOL)): Artifact => ({ name: 'tool', url: `${base}/tool`, sha256: sha, kind: 'binary' });
const quiet = () => {};

describe('fetchBinaries', () => {
  it('installs a verified binary as an executable and records it', async () => {
    await fetchBinaries([binary()], vendor, quiet);
    const file = path.join(vendor, 'tool');
    expect(await readFile(file)).toEqual(TOOL);
    expect((await stat(file)).mode & 0o111).toBe(0o111);
    const manifest = JSON.parse(await readFile(path.join(vendor, 'manifest.json'), 'utf8')) as Record<string, unknown>;
    expect(manifest.tool).toMatchObject({ sourceSha256: sha256(TOOL), fileSha256: sha256(TOOL) });
  });

  it('extracts the binary from a zip', async () => {
    const a: Artifact = { name: 'zipped', url: `${base}/tool.zip`, sha256: sha256(zip), kind: 'zip' };
    await fetchBinaries([a], vendor, quiet);
    expect(await readFile(path.join(vendor, 'zipped'))).toEqual(TOOL);
  });

  it('fails with a clear message on a wrong checksum and installs nothing', async () => {
    const wrong = '0'.repeat(64);
    const err = await fetchBinaries([binary(wrong)], vendor, quiet).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AggregateError);
    const [cause] = (err as AggregateError).errors as Error[];
    expect(cause).toBeInstanceOf(ChecksumError);
    expect((err as Error).message).toContain('SHA256 mismatch for tool');
    expect((err as Error).message).toContain(`expected: ${wrong}`);
    expect((err as Error).message).toContain(`actual:   ${sha256(TOOL)}`);
    expect((await readdir(vendor)).filter((f) => f !== 'manifest.json')).toEqual([]);
  });

  it('skips a binary that is already installed and unchanged', async () => {
    await fetchBinaries([binary()], vendor, quiet);
    await fetchBinaries([binary()], vendor, quiet);
    expect(requests).toEqual(['/tool']);
  });

  it('downloads again when the installed file was changed', async () => {
    await fetchBinaries([binary()], vendor, quiet);
    await writeFile(path.join(vendor, 'tool'), 'tampered');
    await fetchBinaries([binary()], vendor, quiet);
    expect(requests).toEqual(['/tool', '/tool']);
    expect(await readFile(path.join(vendor, 'tool'))).toEqual(TOOL);
  });

  it('reports an HTTP error', async () => {
    const a: Artifact = { ...binary(), url: `${base}/missing` };
    await expect(fetchBinaries([a], vendor, quiet)).rejects.toThrow(/HTTP 404/);
  });
});
