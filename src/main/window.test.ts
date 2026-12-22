import { describe, expect, it } from 'vitest';
import { mainWindowOptions } from './window.ts';

describe('mainWindowOptions', () => {
  it('keeps the renderer sandboxed and isolated', () => {
    expect(mainWindowOptions().webPreferences).toMatchObject({
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    });
  });
});
