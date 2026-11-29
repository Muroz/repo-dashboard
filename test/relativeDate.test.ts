import { describe, expect, it } from 'vitest';
import { formatRelative } from '../src/main/util/relativeDate';

const NOW = new Date('2026-11-28T12:00:00.000Z');
const clock = () => NOW;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe('formatRelative', () => {
  it.each([
    [0, 'just now'],
    [59 * SECOND, 'just now'],
    [MINUTE, '1 minute ago'],
    [5 * MINUTE, '5 minutes ago'],
    [59 * MINUTE, '59 minutes ago'],
    [HOUR, '1 hour ago'],
    [23 * HOUR, '23 hours ago'],
    [DAY, '1 day ago'],
    [3 * DAY, '3 days ago'],
    [29 * DAY, '29 days ago'],
    [30 * DAY, 'months ago'],
    [364 * DAY, 'months ago'],
    [365 * DAY, 'years ago'],
    [10 * 365 * DAY, 'years ago'],
  ])('describes %i ms ago as %s', (ms, expected) => {
    expect(formatRelative(ago(ms), clock)).toBe(expected);
  });

  it('reads a git %aI date with an offset', () => {
    expect(formatRelative('2026-11-25T09:00:00-03:00', clock)).toBe('3 days ago');
  });

  it('treats a future date as just now', () => {
    expect(formatRelative(ago(-HOUR), clock)).toBe('just now');
  });

  it('returns null for a string that is not a date', () => {
    expect(formatRelative('yesterday', clock)).toBeNull();
  });
});
