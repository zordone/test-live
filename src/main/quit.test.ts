import { describe, expect, it } from 'vitest';
import { quitPrompt } from './quit.ts';

describe('quitPrompt', () => {
  it('names one running channel, counts several', () => {
    expect(quitPrompt(['Default'])).toEqual({
      message: 'Quit Test Live?',
      detail: '“Default” is running. Quitting stops it, and players lose the stream.',
    });
    expect(quitPrompt(['Default', 'DVR test']).detail).toBe(
      '2 channels are running. Quitting stops them, and players lose the stream.',
    );
  });
});
