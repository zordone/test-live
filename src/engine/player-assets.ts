// The test page (/player.html) and the player libraries it loads. The libraries are pinned devDependencies (exact
// versions in package.json, checksums in yarn.lock) served by the app itself, so phones need no internet.
// Packaged, electron-builder copies the same files to <resources>/player/ (electron-builder.yml, first used in M5).
import path from 'node:path';

/** Served name (`/player/libs/<name>`) → file inside node_modules. */
export const PLAYER_LIBS: Readonly<Record<string, string>> = {
  'hls.min.js': 'hls.js/dist/hls.min.js',
  'shaka-player.compiled.js': 'shaka-player/dist/shaka-player.compiled.js',
  'dash4.all.min.js': 'dashjs4/dist/dash.all.min.js',
  'dash5.all.min.js': 'dashjs/dist/modern/umd/dash.all.min.js',
};

export interface PlayerAssets {
  /** The test page. */
  page: string;
  /** Served name → absolute file. */
  libs: Record<string, string>;
}

/** From the repo: the page from src/player/, the libraries from node_modules. */
export function devPlayerAssets(repoRoot: string): PlayerAssets {
  return {
    page: path.join(repoRoot, 'src', 'player', 'player.html'),
    libs: Object.fromEntries(
      Object.entries(PLAYER_LIBS).map(([name, file]) => [name, path.join(repoRoot, 'node_modules', file)]),
    ),
  };
}

/** From the packaged app: <resources>/player/player.html and <resources>/player/libs/<name>. */
export function packagedPlayerAssets(resourcesPath: string): PlayerAssets {
  const dir = path.join(resourcesPath, 'player');
  return {
    page: path.join(dir, 'player.html'),
    libs: Object.fromEntries(Object.keys(PLAYER_LIBS).map((name) => [name, path.join(dir, 'libs', name)])),
  };
}
