import { describe, expect, it } from 'vitest';
import { abbreviateHome, formatRelative, homeDirFromDisplayPath } from './format';

describe('abbreviateHome', () => {
  it('replaces the home folder with ~ only on a segment boundary', () => {
    expect(abbreviateHome('/Users/bob', '/Users/bob')).toBe('~');
    expect(abbreviateHome('/Users/bob/Coding/app', '/Users/bob')).toBe('~/Coding/app');
    expect(abbreviateHome('/Users/bob/Coding/app', '/Users/bob/')).toBe('~/Coding/app');
    expect(abbreviateHome('/Users/bobby/app', '/Users/bob')).toBe('/Users/bobby/app');
    expect(abbreviateHome('/srv/Users/bob/app', '/Users/bob')).toBe('/srv/Users/bob/app');
  });

  it('leaves the path alone when home is empty or the root folder', () => {
    expect(abbreviateHome('/a/b', '')).toBe('/a/b');
    expect(abbreviateHome('/a/b', '/')).toBe('/a/b');
  });
});

describe('homeDirFromDisplayPath', () => {
  it('recovers home from a path the main process abbreviated', () => {
    expect(homeDirFromDisplayPath('/Users/bob/Coding/app', '~/Coding/app')).toBe('/Users/bob');
    expect(homeDirFromDisplayPath('/Users/bob', '~')).toBe('/Users/bob');
  });

  it('returns null when the path is outside home or does not match', () => {
    expect(homeDirFromDisplayPath('/srv/app', '/srv/app')).toBeNull();
    expect(homeDirFromDisplayPath('/Users/bob/other', '~/Coding/app')).toBeNull();
    expect(homeDirFromDisplayPath('/app', '~/app')).toBeNull();
  });
});

describe('formatRelative', () => {
  const now = new Date('2026-11-29T12:00:00Z');

  it('picks the largest whole unit', () => {
    expect(formatRelative('2026-11-29T11:59:30Z', now)).toBe('just now');
    expect(formatRelative('2026-11-29T11:55:00Z', now)).toBe('5 minutes ago');
    expect(formatRelative('2026-11-29T09:00:00Z', now)).toBe('3 hours ago');
    expect(formatRelative('2026-11-28T12:00:00Z', now)).toBe('yesterday');
    expect(formatRelative('2026-11-26T12:00:00Z', now)).toBe('3 days ago');
    expect(formatRelative('2026-11-15T12:00:00Z', now)).toBe('2 weeks ago');
    expect(formatRelative('2026-08-29T12:00:00Z', now)).toBe('3 months ago');
    expect(formatRelative('2024-11-29T12:00:00Z', now)).toBe('2 years ago');
  });

  const day = 24 * 60 * 60 * 1000;
  it.each([
    [359, '11 months ago'],
    [360, 'last year'],
    [364, 'last year'],
    [365, 'last year'],
    [-359, 'in 11 months'],
    [-360, 'next year'],
    [-364, 'next year'],
  ])('never shows 12 months: %i days old reads %s', (days, expected) => {
    expect(formatRelative(new Date(now.getTime() - days * day).toISOString(), now)).toBe(expected);
  });

  it('handles a date after now, such as from clock skew', () => {
    expect(formatRelative('2026-11-29T14:00:00Z', now)).toBe('in 2 hours');
  });

  it('returns an unparseable date unchanged', () => {
    expect(formatRelative('not a date', now)).toBe('not a date');
  });
});
