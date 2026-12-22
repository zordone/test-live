import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PLAYER_LIBS, devPlayerAssets, packagedPlayerAssets } from './player-assets.ts';
import { REPO_ROOT } from './test-support.ts';

describe('player assets', () => {
  it('finds the test page and every library in the repo', () => {
    const a = devPlayerAssets(REPO_ROOT);
    expect(fs.existsSync(a.page)).toBe(true);
    for (const file of Object.values(a.libs)) expect(fs.statSync(file).size, file).toBeGreaterThan(100_000);
  });

  it('pins exact versions of the player libraries', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
      devDependencies: Record<string, string>;
    };
    for (const name of ['hls.js', 'shaka-player', 'dashjs', 'dashjs4'])
      expect(pkg.devDependencies[name], name).toMatch(/^(npm:dashjs@)?\d+\.\d+\.\d+$/);
  });

  it('packages the same files where packagedPlayerAssets looks for them (electron-builder.yml)', () => {
    const yml = fs.readFileSync(path.join(REPO_ROOT, 'electron-builder.yml'), 'utf8');
    const packaged = packagedPlayerAssets('/R');
    expect(yml).toContain('  - from: src/player/player.html\n    to: player/player.html');
    for (const [name, file] of Object.entries(PLAYER_LIBS)) {
      expect(yml).toContain(`  - from: node_modules/${file}\n    to: player/libs/${name}`);
      expect(packaged.libs[name]).toBe(`/R/player/libs/${name}`);
    }
    expect(packaged.page).toBe('/R/player/player.html');
  });
});
