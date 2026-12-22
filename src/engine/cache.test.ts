import { describe, expect, it } from 'vitest';
import { SegmentCache } from './cache.ts';
import { Limiter } from './ffmpeg.ts';
import { PlayerTracker } from './players.ts';

describe('SegmentCache', () => {
  it('runs one render for concurrent requests of the same key', async () => {
    const cache = new SegmentCache(1000);
    let calls = 0;
    const make = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 10));
      return Buffer.alloc(10);
    };
    const [a, b, c] = await Promise.all([cache.get('k', make), cache.get('k', make), cache.get('k', make)]);
    expect(calls).toBe(1);
    expect(a).toBe(b);
    expect(b).toBe(c);
    await cache.get('k', make);
    expect(calls).toBe(1);
  });

  it('evicts the least recently used entries above the byte cap', async () => {
    const cache = new SegmentCache(30);
    await cache.get('a', () => Buffer.alloc(10));
    await cache.get('b', () => Buffer.alloc(10));
    await cache.get('c', () => Buffer.alloc(10));
    await cache.get('a', () => Buffer.alloc(10)); // a is now most recent
    await cache.get('d', () => Buffer.alloc(10)); // evicts b
    expect(['a', 'b', 'c', 'd'].filter((k) => cache.has(k))).toEqual(['a', 'c', 'd']);
    expect(cache.bytes).toBe(30);
  });

  it('does not cache failures', async () => {
    const cache = new SegmentCache(100);
    await expect(cache.get('x', () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(cache.has('x')).toBe(false);
    expect(await cache.get('x', () => Buffer.alloc(1))).toHaveLength(1);
  });

  it('drops a channel by key prefix', async () => {
    const cache = new SegmentCache(100);
    await cache.get('a#1/720p/1', () => Buffer.alloc(5));
    await cache.get('b#2/720p/1', () => Buffer.alloc(5));
    cache.deletePrefix('a#1/');
    expect(cache.count).toBe(1);
    expect(cache.bytes).toBe(5);
  });
});

describe('Limiter', () => {
  it('runs at most N tasks at once', async () => {
    const limiter = new Limiter(2);
    let running = 0;
    let peak = 0;
    const task = () =>
      limiter.run(async () => {
        peak = Math.max(peak, ++running);
        await new Promise((r) => setTimeout(r, 5));
        running--;
      });
    await Promise.all(Array.from({ length: 6 }, task));
    expect(peak).toBe(2);
  });
});

describe('PlayerTracker', () => {
  it('counts distinct IP + user agent seen in the last 30 s, never the preview', () => {
    const p = new PlayerTracker();
    p.seen('192.168.1.5', 'Safari', 0);
    p.seen('192.168.1.5', 'Safari', 1000);
    p.seen('192.168.1.5', 'Chrome', 2000);
    p.seen('127.0.0.1', 'Electron', 2000, true);
    expect(p.count(3000)).toBe(2);
    expect(p.count(31_500)).toBe(1); // Safari last seen at 1000
    expect(p.count(40_000)).toBe(0);
  });
});
