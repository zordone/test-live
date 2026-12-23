/**
 * Writes the third-party licences that ship with the app to out/licenses/THIRD_PARTY_LICENSES.txt, which
 * electron-builder copies to Test Live.app/Contents/Resources/licenses (`yarn dist` runs this first).
 *
 * What ships: FFmpeg + ffprobe and mkcert (vendor/), the player libraries on the test page, what Vite bundles into the
 * UI (React, Lucide, uqr, hls.js) and the Satoshi fonts. Electron and Chromium bring their own licence files
 * (LICENSE.electron.txt, LICENSES.chromium.html), which electron-builder adds to the app by itself.
 * The human-readable overview is docs/licenses.md.
 */
import { execFile } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

/** npm packages whose code ships in the app: bundled into the UI, or served by the test page. */
export const PACKAGES: readonly { name: string; why: string }[] = [
  { name: 'react', why: 'the UI' },
  { name: 'react-dom', why: 'the UI' },
  { name: 'scheduler', why: 'the UI (React)' },
  { name: 'lucide-react', why: 'the UI icons' },
  { name: 'uqr', why: 'the QR codes' },
  { name: 'hls.js', why: 'the preview and the test page' },
  { name: 'shaka-player', why: 'the test page' },
  { name: 'dashjs', why: 'the test page (dash.js 5)' },
  { name: 'dashjs4', why: 'the test page (dash.js 4)' },
];

const FFMPEG_SOURCE = [
  'FFmpeg and ffprobe 9.1 (Contents/Resources/vendor), static macOS arm64 builds from https://ffmpeg.martin-riedl.de,',
  'built with --enable-gpl --enable-version3: licensed under the GNU General Public License, version 3 or later.',
  'The full licence: https://www.gnu.org/licenses/gpl-3.0.txt. The source code: https://ffmpeg.org/download.html',
  '(release 9.1); the build scripts: https://ffmpeg.martin-riedl.de. Test Live runs them as separate programs.',
].join('\n');

const SATOSHI = [
  'Satoshi (the UI font), designed by Deni Anggara. Copyright 2017-2021 Indian Type Foundry. All rights reserved.',
  'Satoshi is a trademark of the Indian Type Foundry. Free for personal and commercial use under the Fontshare terms:',
  'https://fontshare.com/terms',
].join('\n');

const rule = '='.repeat(100);
const section = (title: string, body: string) => `${rule}\n${title}\n${rule}\n\n${body.trim()}\n`;

/** The licence file of an installed package: LICENSE, LICENSE.md, LICENCE.txt and so on. */
async function licenseText(dir: string): Promise<string> {
  const file = (await readdir(dir)).find((f) => /^licen[cs]e(\.(md|txt))?$/i.test(f));
  if (!file) throw new Error(`no licence file in ${dir}`);
  return readFile(path.join(dir, file), 'utf8');
}

/** The whole notice. `ffmpegNotice` is what `ffmpeg -L` prints (the licence the binary was built under). */
export async function buildNotice(root: string, ffmpegNotice: string): Promise<string> {
  const parts = [
    'Test Live: third-party software\n\nTest Live includes the following software. Their licences follow.\n',
    section('FFmpeg 9.1 (GPL-3.0-or-later)', `${FFMPEG_SOURCE}\n\n\`ffmpeg -L\`:\n\n${ffmpegNotice}`),
    section(
      'mkcert 1.4.4 (BSD-3-Clause)',
      `mkcert (Contents/Resources/vendor), https://github.com/FiloSottile/mkcert\n\n${await readFile(path.join(root, 'build', 'licenses', 'mkcert.txt'), 'utf8')}`,
    ),
  ];
  for (const { name, why } of PACKAGES) {
    const dir = path.join(root, 'node_modules', name);
    const pkg = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8')) as {
      name: string;
      version: string;
      license: string;
    };
    parts.push(section(`${pkg.name} ${pkg.version} (${pkg.license}), for ${why}`, await licenseText(dir)));
  }
  parts.push(section('Satoshi', SATOSHI));
  return parts.join('\n');
}

async function main(): Promise<void> {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const ffmpeg = process.env.FFMPEG_PATH || path.join(root, 'vendor', 'ffmpeg');
  const { stdout } = await promisify(execFile)(ffmpeg, ['-hide_banner', '-L']);
  const out = path.join(root, 'out', 'licenses');
  await mkdir(out, { recursive: true });
  const file = path.join(out, 'THIRD_PARTY_LICENSES.txt');
  await writeFile(file, await buildNotice(root, stdout.trim()));
  console.log(`licenses: wrote ${path.relative(root, file)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.error(`licenses: ${(err as Error).message}`);
    process.exit(1);
  });
}
