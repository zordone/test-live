/**
 * The complete source code of the FFmpeg build that Test Live bundles, for the GPL: FFmpeg itself, every library
 * compiled into it and the build script that made it. `yarn release` attaches it to each GitHub Release as
 * test-live-<version>-ffmpeg-sources.tar, next to the .dmg. It isn't in the git repo.
 *
 * Where the pins come from: the build script at the commit that made the build (git.martin-riedl.de, "ffmpeg update
 * (version 9.1)") names each library's version and download URL, and the build's versions.txt lists what went in.
 * x264 is the one exception: the script builds x264's master branch, and the binary doesn't record the revision.
 * x264's last commit (0480cb05, 2025-09-10) is older than the build (2026-11-20), so that's the code it built.
 *
 * Every download is pinned by SHA256 and cached in vendor/ffmpeg-sources (gitignored), like fetch-binaries.ts.
 * Build tools the script also compiles (cmake, nasm, ninja, pkg-config) aren't part of the binary and aren't included.
 *
 *   node scripts/ffmpeg-sources.ts licenses           # rewrites build/licenses/ffmpeg-libraries.txt
 *   node scripts/ffmpeg-sources.ts archive <version>  # writes out/release/test-live-<version>-ffmpeg-sources.tar
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, link, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { ChecksumError, download, sha256File, VENDOR_DIR } from './fetch-binaries.ts';

/**
 * The build these sources belong to. scripts/ffmpeg-sources.test.ts fails when fetch-binaries.ts pins another
 * build: update every pin below for it (see docs/licenses.md, "Updating FFmpeg").
 */
export const SOURCES_BUILD = 'https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1';

export interface Source {
  /** The library, as versions.txt names it. */
  name: string;
  version: string;
  /** File name in the archive's sources/ folder. */
  file: string;
  url: string;
  sha256: string;
  /** License files inside the package, for build/licenses/ffmpeg-libraries.txt. Empty for non-packages. */
  licenses: string[];
}

const src = (name: string, version: string, file: string, url: string, sha256: string, licenses: string[]): Source => ({
  name,
  version,
  file,
  url,
  sha256,
  licenses,
});

const X264 = '0480cb05fa188d37ae87e8f4fd8f1aea3711f7ee';

// prettier-ignore
export const SOURCES: readonly Source[] = [
  src('FFmpeg', '9.1', 'ffmpeg-9.1.tar.bz2', 'https://ffmpeg.org/releases/ffmpeg-9.1.tar.bz2',
    '1ba978f21a9cdf3506a98afb6b410f62c42a7225b08952ff437204156dfe7bef', ['ffmpeg-9.1/LICENSE.md', 'ffmpeg-9.1/COPYING.GPLv3']),
  src('aom', '3.15.3', 'libaom-3.15.3.tar.gz', 'https://storage.googleapis.com/aom-releases/libaom-3.15.3.tar.gz',
    '12c01dc731ed7b5a999e28120b45bf58a002ba3435a4ba2cfbc1e084a27c9c04', ['libaom-3.15.3/LICENSE', 'libaom-3.15.3/PATENTS']),
  src('dav1d', '1.5.4', 'dav1d-1.5.4.tar.gz', 'https://code.videolan.org/videolan/dav1d/-/archive/1.5.4/dav1d-1.5.4.tar.gz',
    'a1d5b63d2d38ec9bd03acf643caa51fa22edd1e89c5a109c4807717216bbec07', ['dav1d-1.5.4/COPYING']),
  src('fontconfig', '2.17.1', 'fontconfig-2.17.1.tar.xz', 'https://gitlab.freedesktop.org/api/v4/projects/890/packages/generic/fontconfig/2.17.1/fontconfig-2.17.1.tar.xz',
    '9f5cae93f4fffc1fbc05ae99cdfc708cd60dfd6612ffc0512827025c026fa541', ['fontconfig-2.17.1/COPYING']),
  src('freetype', '2.13.0', 'freetype-2.13.0.tar.gz', 'https://download.savannah.gnu.org/releases/freetype/freetype-2.13.0.tar.gz',
    'a7aca0e532a276ea8d85bd31149f0a74c33d19c8d287116ef8f5f8357b4f1f80', ['freetype-2.13.0/LICENSE.TXT', 'freetype-2.13.0/docs/FTL.TXT']),
  src('fribidi', '1.0.18', 'fribidi-1.0.18.tar.xz', 'https://github.com/fribidi/fribidi/releases/download/v1.0.18/fribidi-1.0.18.tar.xz',
    '1de5e8073d035388b71d0b2d452b1da1f8caeea8a7702997b401fe1b6250727f', ['fribidi-1.0.18/COPYING']),
  src('harfbuzz', '14.4.0', 'harfbuzz-14.4.0.tar.xz', 'https://github.com/harfbuzz/harfbuzz/releases/download/14.4.0/harfbuzz-14.4.0.tar.xz',
    '2357ed966c6ced7bfa720b0640c0231065af01158fbea215093ffa15aed44371', ['harfbuzz-14.4.0/COPYING']),
  src('lame', '4.0', 'lame-4.0.tar.gz', 'https://unlimited.dl.sourceforge.net/project/lame/lame/4.0/lame-4.0.tar.gz',
    '3df5124d5ad3a98312ffd7ba6a9b36230e4f8a3e66d3ce0f425e336c32d216eb', ['lame-4.0/COPYING']),
  src('libass', '0.17.5', 'libass-0.17.5.tar.gz', 'https://github.com/libass/libass/releases/download/0.17.5/libass-0.17.5.tar.gz',
    'caab4b993dd7be6187c55623b789ed75dddefea6e65938af134637c732fe094a', ['libass-0.17.5/COPYING']),
  src('libbluray', '1.5.0', 'libbluray-1.5.0.tar.xz', 'https://download.videolan.org/pub/videolan/libbluray/1.5.0/libbluray-1.5.0.tar.xz',
    'f676408e91a5d321abf8b8d4dfdae36205c297dab5c54c3ec519639025f474a2', ['libbluray-1.5.0/COPYING']),
  src('libiconv', '1.17', 'libiconv-1.17.tar.gz', 'https://ftp.gnu.org/pub/gnu/libiconv/libiconv-1.17.tar.gz',
    '8f74213b56238c85a50a5329f77e06198771e70dd9a739779f4c02f65d971313', ['libiconv-1.17/COPYING.LIB']),
  src('libklvanc', '1.7.0', 'libklvanc-vid.obe.1.7.0.tar.gz', 'https://github.com/stoth68000/libklvanc/archive/refs/tags/vid.obe.1.7.0.tar.gz',
    'a1c40c61eb34c98cd9023735b5769b7f43f4b34096149647c8bdf4de937e84c3', ['libklvanc-vid.obe.1.7.0/lgpl-2.1.txt']),
  src('libogg', '1.3.6', 'libogg-1.3.6.tar.gz', 'https://ftp.osuosl.org/pub/xiph/releases/ogg/libogg-1.3.6.tar.gz',
    '83e6704730683d004d20e21b8f7f55dcb3383cdf84c0daedf30bde175f774638', ['libogg-1.3.6/COPYING']),
  src('libtheora', '1.2.0', 'libtheora-1.2.0.tar.gz', 'https://downloads.xiph.org/releases/theora/libtheora-1.2.0.tar.gz',
    '279327339903b544c28a92aeada7d0dcfd0397b59c2f368cc698ac56f515906e', ['libtheora-1.2.0/COPYING']),
  src('libvmaf', '3.2.1', 'vmaf-3.2.1.tar.gz', 'https://github.com/Netflix/vmaf/archive/refs/tags/v3.2.1.tar.gz',
    '5df7386911bc15fd1ca783132528748d219768ae4fc5f8e0b61184f041648092', ['vmaf-3.2.1/LICENSE']),
  src('libvorbis', '1.3.7', 'libvorbis-1.3.7.tar.gz', 'https://ftp.osuosl.org/pub/xiph/releases/vorbis/libvorbis-1.3.7.tar.gz',
    '0e982409a9c3fc82ee06e08205b1355e5c6aa4c36bca58146ef399621b0ce5ab', ['libvorbis-1.3.7/COPYING']),
  src('libwebp', '1.6.0', 'libwebp-1.6.0.tar.gz', 'https://github.com/webmproject/libwebp/archive/refs/tags/v1.6.0.tar.gz',
    '93a852c2b3efafee3723efd4636de855b46f9fe1efddd607e1f42f60fc8f2136', ['libwebp-1.6.0/COPYING', 'libwebp-1.6.0/PATENTS']),
  src('libxml2', '2.15.4', 'libxml2-2.15.4.tar.xz', 'https://download.gnome.org/sources/libxml2/2.15/libxml2-2.15.4.tar.xz',
    '98087fd181d9070724f3fbc65c7377db03038eb92bd882374daff44940138821', ['libxml2-2.15.4/Copyright']),
  src('openh264', '2.6.0', 'openh264-2.6.0.tar.gz', 'https://github.com/cisco/openh264/archive/v2.6.0.tar.gz',
    '558544ad358283a7ab2930d69a9ceddf913f4a51ee9bf1bfb9e377322af81a69', ['openh264-2.6.0/LICENSE']),
  src('openJPEG', '2.5.4', 'openjpeg-2.5.4.tar.gz', 'https://github.com/uclouvain/openjpeg/archive/refs/tags/v2.5.4.tar.gz',
    'a695fbe19c0165f295a8531b1e4e855cd94d0875d2f88ec4b61080677e27188a', ['openjpeg-2.5.4/LICENSE']),
  src('openssl', '3.6.5', 'openssl-3.6.5.tar.gz', 'https://github.com/openssl/openssl/releases/download/openssl-3.6.5/openssl-3.6.5.tar.gz',
    'a2157c2830efdec3788939b00c9b0638306d3f0bbb76dc4832ee503bb397df98', ['openssl-3.6.5/LICENSE.txt']),
  src('opus', '1.6.1', 'opus-1.6.1.tar.gz', 'https://downloads.xiph.org/releases/opus/opus-1.6.1.tar.gz',
    '6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1', ['opus-1.6.1/COPYING']),
  src('rav1e', '0.8.1', 'rav1e-0.8.1.tar.gz', 'https://github.com/xiph/rav1e/archive/refs/tags/v0.8.1.tar.gz',
    '06d1523955fb6ed9cf9992eace772121067cca7e8926988a1ee16492febbe01e', ['rav1e-0.8.1/LICENSE', 'rav1e-0.8.1/PATENTS']),
  src('sdl', '2.32.10', 'SDL2-2.32.10.tar.gz', 'https://www.libsdl.org/release/SDL2-2.32.10.tar.gz',
    '5f5993c530f084535c65a6879e9b26ad441169b3e25d789d83287040a9ca5165', ['SDL2-2.32.10/LICENSE.txt']),
  src('snappy', '1.2.2', 'snappy-1.2.2.tar.gz', 'https://github.com/google/snappy/archive/refs/tags/1.2.2.tar.gz',
    '90f74bc1fbf78a6c56b3c4a082a05103b3a56bb17bca1a27e052ea11723292dc', ['snappy-1.2.2/COPYING']),
  src('srt', '1.5.7', 'srt-1.5.7.tar.gz', 'https://github.com/Haivision/srt/archive/refs/tags/v1.5.7.tar.gz',
    '017cd1e437ef2073a4dd10ddf7b55e86bc3d6ebac0393d13bd22f6a57055d32b', ['srt-1.5.7/LICENSE']),
  src('svt-av1', '4.2.0', 'SVT-AV1-v4.2.0.tar.gz', 'https://gitlab.com/AOMediaCodec/SVT-AV1/-/archive/v4.2.0/SVT-AV1-v4.2.0.tar.gz',
    'c7b13c4a84bd3751aa35fcc72be13e6875467e7c2216879251a486e5b1e4e740', ['SVT-AV1-v4.2.0/LICENSE.md', 'SVT-AV1-v4.2.0/PATENTS.md']),
  src('vpx', '1.17.0', 'libvpx-1.17.0.tar.gz', 'https://github.com/webmproject/libvpx/archive/v1.17.0.tar.gz',
    '1020f184046187baa2985dbde38e0691f49c44088bca7a1842b0236c6081dc0a', ['libvpx-1.17.0/LICENSE', 'libvpx-1.17.0/PATENTS']),
  src('vvenc', '1.14.0', 'vvenc-1.14.0.tar.gz', 'https://github.com/fraunhoferhhi/vvenc/archive/refs/tags/v1.14.0.tar.gz',
    'dd43d061d59dbc0d9b9ae5b99cb40672877dd811646228938f065798939ee174', ['vvenc-1.14.0/LICENSE.txt']),
  src('x264', `0.165 (${X264.slice(0, 8)})`, `x264-${X264}.tar.gz`, `https://code.videolan.org/videolan/x264/-/archive/${X264}/x264-${X264}.tar.gz`,
    'd0967a1348c85dfde363bb52610403be898171493100561efa0dd05d5fd1ae50', [`x264-${X264}/COPYING`]),
  src('x265', '4.2', 'x265-4.2.tar.gz', 'https://bitbucket.org/multicoreware/x265_git/get/4.2.tar.gz',
    '0a3d41f6b4e2fe5a49d783d6631bd1a49c44cdf999074a3ff09e2cb71ac8ed33', ['multicoreware-x265_git-e444744c0397/COPYING']),
  src('zimg', '3.0.6', 'zimg-3.0.6.tar.gz', 'https://github.com/sekrit-twc/zimg/archive/refs/tags/release-3.0.6.tar.gz',
    'be89390f13a5c9b2388ce0f44a5e89364a20c1c57ce46d382b1fcc3967057577', ['zimg-release-3.0.6/COPYING']),
  src('zlib', '1.3.2', 'zlib-1.3.2.tar.gz', 'https://www.zlib.net/fossils/zlib-1.3.2.tar.gz',
    'bb329a0a2cd0274d05519d61c667c062e06990d72e125ee2dfa8de64f0119d16', ['zlib-1.3.2/LICENSE']),
  src('zvbi', '0.2.35', 'zvbi-0.2.35.tar.bz2', 'https://sourceforge.net/projects/zapping/files/zvbi/0.2.35/zvbi-0.2.35.tar.bz2/download',
    'fc883c34111a487c4a783f91b1b2bb5610d8d8e58dcba80c7ab31e67e4765318', ['zvbi-0.2.35/COPYING.LIB', 'zvbi-0.2.35/COPYING']),
  // How it was built: the build script (Apache-2.0) at the commit that made this build, and the build's own list of
  // versions and its configure line.
  src('build script', '78d7b7d', 'build-script-78d7b7d.tar.gz', 'https://git.martin-riedl.de/ffmpeg/build-script/archive/78d7b7d.tar.gz',
    '27ba4cb4b5101f8e24f0998634c114616b6e949fe7af358e39347ca02f285dec', []),
  src('versions.txt', '9.1', 'versions.txt', `${SOURCES_BUILD}/versions.txt`,
    '664350204259c7df6a832d64aa731afd58da527f3d7f985c9678509e756e940b', []),
];

export const SOURCES_DIR = path.join(VENDOR_DIR, 'ffmpeg-sources');
const root = path.join(import.meta.dirname, '..');
export const LIBRARY_LICENSES = path.join(root, 'build', 'licenses', 'ffmpeg-libraries.txt');
const run = promisify(execFile);

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

/** Downloads what's missing from the cache and checks every file's SHA256. Rejects if any of them failed. */
export async function fetchSources(
  sources: readonly Source[] = SOURCES,
  dir: string = SOURCES_DIR,
  log: (line: string) => void = console.log,
): Promise<void> {
  await mkdir(dir, { recursive: true });
  const results = await Promise.allSettled(
    sources.map(async (s) => {
      const file = path.join(dir, s.file);
      if ((await exists(file)) && (await sha256File(file)) === s.sha256) return;
      log(`ffmpeg-sources: downloading ${s.file}`);
      const tmp = await mkdtemp(path.join(dir, '.tmp-'));
      try {
        await download(s.url, path.join(tmp, s.file));
        const actual = await sha256File(path.join(tmp, s.file));
        if (actual !== s.sha256) {
          throw new ChecksumError(
            [
              `SHA256 mismatch for ${s.file}.`,
              `  url:      ${s.url}`,
              `  expected: ${s.sha256}`,
              `  actual:   ${actual}`,
              'The download is damaged or the file changed upstream: check it before updating the pin in',
              'scripts/ffmpeg-sources.ts. An earlier release has the original in its ffmpeg-sources.tar.',
            ].join('\n'),
          );
        }
        await rename(path.join(tmp, s.file), file);
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
    }),
  );
  const errors = results.flatMap((r) => (r.status === 'rejected' ? [r.reason as Error] : []));
  if (errors.length > 0) throw new AggregateError(errors, errors.map((e) => e.message).join('\n\n'));
  log(`ffmpeg-sources: ${sources.length} files verified in ${path.relative(root, dir)}`);
}

/** The license texts of everything compiled into the binary, read from the packages; a text repeated (but for whitespace) appears once. */
export async function libraryLicenses(
  sources: readonly Source[] = SOURCES,
  dir: string = SOURCES_DIR,
): Promise<string> {
  const rule = '-'.repeat(100);
  const seen = new Map<string, string>();
  const parts = [
    [
      'The libraries built into FFmpeg and ffprobe, and their licenses (from each source package; written by',
      'scripts/ffmpeg-sources.ts). Their complete source code is in the ffmpeg-sources.tar of each Test Live release.',
    ].join('\n'),
  ];
  for (const s of sources) {
    for (const entry of s.licenses) {
      const { stdout } = await run('tar', ['-xOf', path.join(dir, s.file), entry], { maxBuffer: 16 * 1024 * 1024 });
      const text = stdout.trim();
      const hash = createHash('sha256').update(text.replace(/\s+/g, ' ')).digest('hex');
      const first = seen.get(hash);
      const title = `${s.name} ${s.version}: ${entry.slice(entry.indexOf('/') + 1)}`;
      parts.push(`${rule}\n${title}\n${rule}\n\n${first ? `The same text as ${first}, above.` : text}`);
      if (!first) seen.set(hash, title);
    }
  }
  return `${parts.join('\n\n')}\n`;
}

/** The archive's README: what this is and how it fits together. */
function readme(version: string): string {
  const libs = SOURCES.filter((s) => s.licenses.length > 0);
  return [
    `Test Live ${version}: the source code of its FFmpeg`,
    '',
    'Test Live bundles FFmpeg and ffprobe 9.1, unchanged, as the static macOS arm64 builds published at',
    `${SOURCES_BUILD}/ (ffmpeg.zip, ffprobe.zip). They are licensed under the GNU General`,
    'Public License, version 3 or later. This archive is their complete corresponding source:',
    '',
    ...libs.map((s) => `  sources/${s.file.padEnd(52)} ${s.name} ${s.version}`),
    '',
    'How they were built:',
    '',
    '  sources/build-script-78d7b7d.tar.gz  the build script (https://git.martin-riedl.de/ffmpeg/build-script), at the',
    '                                       commit that made this build ("ffmpeg update (version 9.1)")',
    "  sources/versions.txt                 the build's own list: the configure line and every library's version",
    '',
    "The build script downloads x264's master branch, and the binary doesn't record which revision that was. x264's",
    `last commit on master, ${X264} (2025-09-10), is older than the build`,
    '(2026-11-20), so that is the revision included here.',
    '',
    'Test Live itself is MIT-licensed and runs FFmpeg as a separate program: https://github.com/zordone/test-live',
    '',
  ].join('\n');
}

/** Writes the archive (a plain tar: the packages are already compressed) and returns its path. */
export async function buildSourcesArchive(version: string, outDir: string): Promise<string> {
  await fetchSources();
  const name = `test-live-${version}-ffmpeg-sources`;
  const staging = path.join(outDir, `.staging-${name}`);
  await rm(staging, { recursive: true, force: true });
  // The archive's layout, as hard links to the cached files (vendor/ and out/ are on the same disk): no copies.
  await mkdir(path.join(staging, name, 'sources'), { recursive: true });
  await writeFile(path.join(staging, name, 'README.txt'), readme(version));
  for (const s of SOURCES) await link(path.join(SOURCES_DIR, s.file), path.join(staging, name, 'sources', s.file));
  const archive = path.join(outDir, `${name}.tar`);
  await rm(archive, { force: true });
  await run('tar', ['-cf', archive, '-C', staging, name]);
  await rm(staging, { recursive: true, force: true });
  return archive;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, version] = process.argv.slice(2);
  const main = async () => {
    if (command === 'licenses') {
      await fetchSources();
      await writeFile(LIBRARY_LICENSES, await libraryLicenses());
      console.log(`ffmpeg-sources: wrote ${path.relative(root, LIBRARY_LICENSES)}`);
    } else if (command === 'archive' && version) {
      await mkdir(path.join(root, 'out', 'release'), { recursive: true });
      console.log(`ffmpeg-sources: wrote ${await buildSourcesArchive(version, path.join(root, 'out', 'release'))}`);
    } else {
      throw new Error('usage: node scripts/ffmpeg-sources.ts licenses | archive <version>');
    }
  };
  main().catch((err: Error) => {
    console.error(`\nffmpeg-sources failed:\n\n${err.message}\n`);
    process.exitCode = 1;
  });
}
