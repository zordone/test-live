import { describe, expect, it } from 'vitest';
import { APP_NAME, DEFAULT_PORTS } from './app-info.ts';

describe('app info', () => {
  it('names the app and its default ports', () => {
    expect(APP_NAME).toBe('Test Live');
    expect(DEFAULT_PORTS).toEqual({ http: 7357, https: 7358 });
  });
});
