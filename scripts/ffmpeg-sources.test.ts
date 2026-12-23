import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ChecksumError, FFMPEG_BUILD } from './fetch-binaries.ts';
import { fetchSources, LIBRARY_LICENSES, type Source, SOURCES, SOURCES_BUILD } from './ffmpeg-sources.ts';

describe('the FFmpeg sources list', () => {
  it('belongs to the FFmpeg build that fetch-binaries.ts installs', () => {
    // Pinned another build? Update every source for it: docs/licenses.md, "Updating FFmpeg".
    expect(SOURCES_BUILD).toBe(FFMPEG_BUILD);
  });

  it('pins every file by an https URL and a SHA256, with unique names', () => {
    for (const s of SOURCES) {
      expect(s.url).toMatch(/^https:\/\//);
      expect(s.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(new Set(SOURCES.map((s) => s.file)).size).toBe(SOURCES.length);
  });

  it('has the license texts of every library in build/licenses/ffmpeg-libraries.txt', async () => {
    // Out of date? `node scripts/ffmpeg-sources.ts licenses` rewrites it.
    const text = await readFile(LIBRARY_LICENSES, 'utf8');
    for (const s of SOURCES) {
      for (const entry of s.licenses) {
        expect(text).toContain(`\n${s.name} ${s.version}: ${entry.slice(entry.indexOf('/') + 1)}\n`);
      }
    }
  });
});

describe('fetchSources', () => {
  const BODY = Buffer.from('a source package');
  const sha = createHash('sha256').update(BODY).digest('hex');
  let server: Server;
  let base: string;
  let requests = 0;
  let work: string;

  beforeAll(async () => {
    work = await mkdtemp(path.join(os.tmpdir(), 'ffmpeg-sources-test-'));
    server = createServer((_req, res) => {
      requests++;
      res.writeHead(200).end(BODY);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.close();
    await rm(work, { recursive: true, force: true });
  });

  const source = (sha256: string): Source => ({
    name: 'lib',
    version: '1.0',
    file: 'lib-1.0.tar.gz',
    url: `${base}/lib`,
    sha256,
    licenses: [],
  });
  const quiet = () => {};

  it('downloads a verified file once, then uses the cache', async () => {
    const dir = await mkdtemp(path.join(work, 'cache-'));
    await fetchSources([source(sha)], dir, quiet);
    expect(await readFile(path.join(dir, 'lib-1.0.tar.gz'))).toEqual(BODY);
    const before = requests;
    await fetchSources([source(sha)], dir, quiet);
    expect(requests).toBe(before);
  });

  it('rejects a file whose SHA256 does not match, and keeps nothing of it', async () => {
    const dir = await mkdtemp(path.join(work, 'cache-'));
    const error = await fetchSources([source('0'.repeat(64))], dir, quiet).catch((err: AggregateError) => err);
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors[0]).toBeInstanceOf(ChecksumError);
    expect(await readdir(dir)).toEqual([]);
  });
});
