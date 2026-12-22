import { describe, expect, it } from 'vitest';
import { drawtextLiteral, filterValue, localDate, mmss, secondsSinceUtcMidnight, shortClock, vttTime } from './text.ts';

describe('text helpers', () => {
  it('escapes literal drawtext text (\\ and %)', () => {
    expect(drawtextLiteral('50% done')).toBe('50\\% done');
    expect(drawtextLiteral('a\\b')).toBe('a\\\\b');
    expect(drawtextLiteral('Program 3 · 12:04')).toBe('Program 3 · 12:04');
  });

  it('escapes filter graph values at both levels', () => {
    expect(filterValue('/tmp/a b/c.txt')).toBe('/tmp/a b/c.txt');
    // ':' → '\:' (option level) → '\\:' (graph level escapes the backslash), as in FFmpeg's quoting docs.
    expect(filterValue('C:x')).toBe('C\\\\:x');
    expect(filterValue("it's")).toBe("it\\\\\\'s");
    expect(filterValue('a,b[c];d')).toBe('a\\,b\\[c\\]\\;d');
  });

  it('formats clocks and durations', () => {
    expect(mmss(0)).toBe('00:00');
    expect(mmss(724)).toBe('12:04');
    expect(mmss(900)).toBe('15:00');
    expect(vttTime(0)).toBe('00:00:00.000');
    expect(vttTime(3661.5)).toBe('01:01:01.500');
    expect(shortClock(new Date(2026, 11, 22, 14, 45, 0).getTime())).toBe('14:45');
    expect(shortClock(new Date(2026, 11, 22, 14, 45, 6).getTime())).toBe('14:45:06');
    expect(localDate(new Date(2026, 11, 22, 9).getTime())).toBe('Tue 2026-12-22');
    expect(secondsSinceUtcMidnight(Date.parse('2026-12-22T01:02:03.500Z'))).toBe(3723.5);
  });
});
