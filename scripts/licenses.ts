/**
 * Writes the third-party licenses that ship with the app to out/licenses/THIRD_PARTY_LICENSES.txt, which
 * electron-builder copies to Test Live.app/Contents/Resources/licenses (`yarn dist` runs this first).
 *
 * What ships: FFmpeg + ffprobe and mkcert (vendor/), the player libraries on the test page, what Vite bundles into the
 * UI (React, Lucide, uqr, hls.js) and the Manrope font. Electron and Chromium bring their own license files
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

/** Where the FFmpeg source is: next to the .dmg, on this version's GitHub Release (scripts/release.ts). */
const ffmpegSource = (homepage: string, version: string) =>
  [
    'FFmpeg and ffprobe 9.1 (Contents/Resources/vendor), unchanged static macOS arm64 builds from',
    'https://ffmpeg.martin-riedl.de, built with --enable-gpl --enable-version3: licensed under the GNU General Public',
    'License, version 3 or later (its full text is below, with the licenses of the libraries built into them).',
    'Test Live runs them as separate programs.',
    '',
    'Their complete source code (FFmpeg, every library built into it, and the build script) is published with this',
    `release of Test Live: test-live-${version}-ffmpeg-sources.tar on ${homepage}/releases/tag/v${version}`,
  ].join('\n');

const rule = '='.repeat(100);
const section = (title: string, body: string) => `${rule}\n${title}\n${rule}\n\n${body.trim()}\n`;

/** The license file of an installed package: LICENSE, LICENSE.md, LICENCE.txt and so on. */
async function licenseText(dir: string): Promise<string> {
  const file = (await readdir(dir)).find((f) => /^licen[cs]e(\.(md|txt))?$/i.test(f));
  if (!file) throw new Error(`no license file in ${dir}`);
  return readFile(path.join(dir, file), 'utf8');
}

/** The whole notice. `ffmpegNotice` is what `ffmpeg -L` prints (the license the binary was built under). */
export async function buildNotice(root: string, ffmpegNotice: string): Promise<string> {
  const app = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as {
    version: string;
    homepage: string;
  };
  const libraries = await readFile(path.join(root, 'build', 'licenses', 'ffmpeg-libraries.txt'), 'utf8');
  const parts = [
    'Test Live: third-party software\n\nTest Live includes the following software. Their licenses follow.\n',
    section(
      'FFmpeg 9.1 (GPL-3.0-or-later)',
      `${ffmpegSource(app.homepage, app.version)}\n\n\`ffmpeg -L\`:\n\n${ffmpegNotice}\n\n${libraries}`,
    ),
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
  const manrope = await readFile(path.join(root, 'src', 'renderer', 'assets', 'fonts', 'Manrope-OFL.txt'), 'utf8');
  parts.push(section('Manrope (OFL-1.1), the UI font, https://github.com/googlefonts/manrope', manrope));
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
