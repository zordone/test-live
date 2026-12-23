import { describe, expect, it } from 'vitest';
import { mainWindowOptions } from './window.ts';

describe('mainWindowOptions', () => {
  it('keeps the renderer sandboxed and isolated', () => {
    expect(mainWindowOptions('/x/preload.cjs').webPreferences).toMatchObject({
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: '/x/preload.cjs',
    });
  });
});
