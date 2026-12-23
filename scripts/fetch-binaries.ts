/**
 * Fetches the bundled binaries (FFmpeg, ffprobe, mkcert) into vendor/ at dev/build time.
 *
 * Every download is pinned by URL and SHA256; a mismatch fails loudly and installs nothing.
 * The app itself never downloads anything at runtime: electron-builder copies vendor/ into the
 * app bundle (extraResources), and src/engine/binaries.ts resolves the paths.
 *
 * Runs on `yarn install` (postinstall) and before `yarn build`. Node built-ins only, so it works
 * before any dependency is installed. Installed files are recorded in vendor/manifest.json; a
 * file whose pin and content still match is not downloaded again.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

export interface Artifact {
  /** File name of the binary inside vendor/. */
  name: string;
  url: string;
  /** SHA256 of the downloaded file (the zip for `zip` artifacts). */
  sha256: string;
  /** `zip`: an archive holding `name` at its root. `binary`: the download is the binary itself. */
  kind: 'zip' | 'binary';
}

// FFmpeg 9.1 static, macOS arm64, from https://ffmpeg.martin-riedl.de (Developer ID signed, GPL build).
// The SHA256s match the site's published .sha256 files.
export const FFMPEG_BUILD = 'https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1';

export const ARTIFACTS: readonly Artifact[] = [
  {
    name: 'ffmpeg',
    url: `${FFMPEG_BUILD}/ffmpeg.zip`,
    sha256: '1f66e9a690a7f1c9e60b012379f8869c11818d1797f45b21dbb2f2564ba61ae1',
    kind: 'zip',
  },
  {
    name: 'ffprobe',
    url: `${FFMPEG_BUILD}/ffprobe.zip`,
    sha256: '6ef2df5f575042923a28537ab37adf936f28bf3e7b85de23a1447ed447ec1dbd',
    kind: 'zip',
  },
  {
    name: 'mkcert',
    url: 'https://github.com/FiloSottile/mkcert/releases/download/v1.4.4/mkcert-v1.4.4-darwin-arm64',
    sha256: 'c8af0df44bce04359794dad8ea28d750437411d632748049d08644ffb66a60c6',
    kind: 'binary',
  },
];

export const VENDOR_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'vendor');
const MANIFEST = 'manifest.json';

interface ManifestEntry {
  url: string;
  /** SHA256 of the download (matches the pin). */
  sourceSha256: string;
  /** SHA256 of the installed binary, to notice a changed or damaged file. */
  fileSha256: string;
}
type Manifest = Record<string, ManifestEntry>;

export class ChecksumError extends Error {
  override name = 'ChecksumError';
}

export async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

export async function download(url: string, dest: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(url, { redirect: 'follow' });
  } catch (err) {
    throw new Error(`Could not download ${url}: ${(err as Error).message}. Check the network connection.`, {
      cause: err,
    });
  }
  if (!res.ok || !res.body) throw new Error(`Could not download ${url}: HTTP ${res.status} ${res.statusText}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(dest));
}

async function readManifest(vendorDir: string): Promise<Manifest> {
  try {
    return JSON.parse(await readFile(path.join(vendorDir, MANIFEST), 'utf8')) as Manifest;
  } catch {
    return {};
  }
}

async function isUpToDate(a: Artifact, vendorDir: string, entry: ManifestEntry | undefined): Promise<boolean> {
  const file = path.join(vendorDir, a.name);
  if (!entry || entry.sourceSha256 !== a.sha256 || !(await exists(file))) return false;
  return (await sha256File(file)) === entry.fileSha256;
}

/**
 * Downloads one artifact, verifies its SHA256 and installs the binary as vendor/<name>.
 * Throws ChecksumError (and leaves vendor/ untouched) when the checksum doesn't match.
 */
export async function installArtifact(a: Artifact, vendorDir: string): Promise<ManifestEntry> {
  await mkdir(vendorDir, { recursive: true });
  const tmp = await mkdtemp(path.join(vendorDir, `.tmp-${a.name}-`));
  try {
    const downloaded = path.join(tmp, 'download');
    await download(a.url, downloaded);
    const actual = await sha256File(downloaded);
    if (actual !== a.sha256) {
      throw new ChecksumError(
        [
          `SHA256 mismatch for ${a.name}, nothing was installed.`,
          `  url:      ${a.url}`,
          `  expected: ${a.sha256}`,
          `  actual:   ${actual}`,
          'The download is damaged or the file changed upstream. If a new version is intended,',
          'check it and update the pin in scripts/fetch-binaries.ts.',
        ].join('\n'),
      );
    }
    let binary = downloaded;
    if (a.kind === 'zip') {
      const extracted = path.join(tmp, 'extracted');
      await promisify(execFile)('/usr/bin/ditto', ['-x', '-k', downloaded, extracted]);
      binary = path.join(extracted, a.name);
      if (!(await exists(binary))) throw new Error(`${a.url} does not contain ${a.name} at its root.`);
    }
    await chmod(binary, 0o755);
    const fileSha256 = await sha256File(binary);
    await rename(binary, path.join(vendorDir, a.name));
    return { url: a.url, sourceSha256: a.sha256, fileSha256 };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/** Installs every artifact that is missing or outdated. Rejects if any of them failed. */
export async function fetchBinaries(
  artifacts: readonly Artifact[] = ARTIFACTS,
  vendorDir: string = VENDOR_DIR,
  log: (line: string) => void = console.log,
): Promise<void> {
  const manifest = await readManifest(vendorDir);
  const results = await Promise.allSettled(
    artifacts.map(async (a) => {
      if (await isUpToDate(a, vendorDir, manifest[a.name])) {
        log(`fetch-binaries: ${a.name} is up to date`);
        return;
      }
      log(`fetch-binaries: downloading ${a.name} from ${a.url}`);
      manifest[a.name] = await installArtifact(a, vendorDir);
      log(`fetch-binaries: ${a.name} installed and verified`);
    }),
  );
  await mkdir(vendorDir, { recursive: true });
  await writeFile(path.join(vendorDir, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
  const errors = results.flatMap((r) => (r.status === 'rejected' ? [r.reason as Error] : []));
  if (errors.length > 0) throw new AggregateError(errors, errors.map((e) => e.message).join('\n\n'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  fetchBinaries().catch((err: Error) => {
    console.error(`\nfetch-binaries failed:\n\n${err.message}\n`);
    process.exitCode = 1;
  });
}
