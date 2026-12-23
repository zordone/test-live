import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildNotice, PACKAGES } from './licenses.ts';

const root = path.join(import.meta.dirname, '..');

describe('third-party licenses', () => {
  it('lists every runtime dependency (Vite bundles them all into the UI)', async () => {
    const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    const listed = PACKAGES.map((p) => p.name);
    for (const name of Object.keys(pkg.dependencies)) expect(listed).toContain(name);
  });

  it('has each package, FFmpeg, mkcert and Manrope with its license text', async () => {
    const notice = await buildNotice(root, 'GPL NOTICE FROM FFMPEG');
    expect(notice).toContain('GPL NOTICE FROM FFMPEG');
    expect(notice).toContain('Copyright (c) 2018 The mkcert Authors');
    expect(notice).toContain('The Manrope Project Authors');
    for (const { name } of PACKAGES) {
      const pkg = JSON.parse(await readFile(path.join(root, 'node_modules', name, 'package.json'), 'utf8')) as {
        name: string;
        version: string;
      };
      expect(notice).toContain(`\n${pkg.name} ${pkg.version} (`);
    }
    // Every package brought its own text: Apache, BSD, MIT and ISC.
    expect(notice).toContain('Apache License');
    expect(notice).toContain('Redistribution and use in source and binary forms');
    expect(notice).toContain('Permission is hereby granted, free of charge');
    expect(notice).toContain('Permission to use, copy, modify, and/or distribute');
  });
});
