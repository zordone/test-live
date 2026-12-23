import { describe, expect, it } from 'vitest';
import { KeepAwake, type Blocker } from './keep-awake.ts';

function setup(idleMs = 1000) {
  let t = 0;
  const calls: string[] = [];
  const blocker: Blocker = { start: () => calls.push('start'), stop: () => calls.push('stop') };
  const k = new KeepAwake({ blocker, idleMs, now: () => t });
  return { k, calls, at: (ms: number) => (t = ms) };
}

const idle = { running: 0, players: 0 };
const live = (players = 0) => ({ running: 1, players });

describe('KeepAwake', () => {
  it('off: never holds the Mac awake', () => {
    const { k, calls } = setup();
    expect(k.update('off', live(3))).toBe(false);
    expect(calls).toEqual([]);
  });

  it('live: holds it while any channel runs, players or not', () => {
    const { k, calls, at } = setup();
    expect(k.update('live', idle)).toBe(false);
    expect(k.update('live', live())).toBe(true);
    at(1_000_000);
    expect(k.update('live', live())).toBe(true);
    expect(k.update('live', idle)).toBe(false);
    expect(calls).toEqual(['start', 'stop']);
  });

  it('players: lets the Mac sleep once nobody watched for the idle time', () => {
    const { k, calls, at } = setup(1000);
    // Starting a channel counts as activity: a player has time to connect.
    expect(k.update('players', live())).toBe(true);
    at(999);
    expect(k.update('players', live())).toBe(true);
    at(1000);
    expect(k.update('players', live())).toBe(false);
    // A player comes: awake again, and the idle time counts from when it was last seen.
    at(5000);
    expect(k.update('players', live(1))).toBe(true);
    at(5500);
    expect(k.update('players', live())).toBe(true);
    at(6000);
    expect(k.update('players', live())).toBe(false);
    expect(calls).toEqual(['start', 'stop', 'start', 'stop']);
  });

  it('players: stopping every channel lets the Mac sleep at once; a new start restarts the idle time', () => {
    const { k, at } = setup(1000);
    k.update('players', live(2));
    expect(k.update('players', idle)).toBe(false);
    at(10_000);
    expect(k.update('players', live())).toBe(true);
    at(10_999);
    expect(k.update('players', live())).toBe(true);
  });

  it('follows a change of mode', () => {
    const { k, calls } = setup();
    k.update('live', live());
    expect(k.update('off', live())).toBe(false);
    expect(k.update('live', live())).toBe(true);
    expect(k.awake).toBe(true);
    k.release();
    expect(k.awake).toBe(false);
    expect(calls).toEqual(['start', 'stop', 'start', 'stop']);
  });
});
