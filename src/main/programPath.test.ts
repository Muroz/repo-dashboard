import { describe, expect, it } from 'vitest';
import { fakeProgramFs } from './__tests__/fakeProgramFs';
import { buildSearchPath, resolveProgram } from './programPath';

// The PATH an app inherits when the user opens it from Finder.
const FINDER_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
const SYSTEM_DIRS = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];

describe('buildSearchPath and resolveProgram from Finder', () => {
  const fs = fakeProgramFs({
    dirs: [...SYSTEM_DIRS, '/opt/homebrew/bin'],
    executables: ['/usr/bin/git', '/opt/homebrew/bin/git'],
  });

  it('adds the Homebrew folder before /usr/bin and drops the missing /usr/local/bin', () => {
    expect(buildSearchPath({ PATH: FINDER_PATH }, fs)).toEqual([
      '/opt/homebrew/bin',
      '/usr/bin',
      '/bin',
      '/usr/sbin',
      '/sbin',
    ]);
  });

  it('picks Homebrew git over the /usr/bin/git shim', () => {
    expect(resolveProgram('git', { PATH: FINDER_PATH }, fs)).toBe('/opt/homebrew/bin/git');
  });

  it('falls back to /usr/bin/git when Homebrew has none', () => {
    const plain = fakeProgramFs({ dirs: [...SYSTEM_DIRS, '/opt/homebrew/bin'], executables: ['/usr/bin/git'] });
    expect(resolveProgram('git', { PATH: FINDER_PATH }, plain)).toBe('/usr/bin/git');
  });

  it('returns null when no folder has an executable git', () => {
    const none = fakeProgramFs({ dirs: SYSTEM_DIRS, files: ['/opt/homebrew/bin/git'] });
    expect(resolveProgram('git', { PATH: FINDER_PATH }, none)).toBeNull();
  });
});

describe('buildSearchPath from a terminal', () => {
  const PATH = [
    '/Users/me/.local/bin',
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/opt/homebrew/bin',
    '/Users/me/gone',
    'relative/bin',
    '.',
  ].join(':');
  const fs = fakeProgramFs({
    dirs: ['/Users/me/.local/bin', '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', 'relative/bin', '.'],
  });

  it('keeps the order, drops duplicates, missing folders and relative entries', () => {
    expect(buildSearchPath({ PATH }, fs)).toEqual([
      '/Users/me/.local/bin',
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin',
      '/bin',
    ]);
  });

  it('moves a Homebrew folder listed after /usr/bin to just before it', () => {
    expect(buildSearchPath({ PATH: '/usr/bin:/bin:/usr/local/bin' }, fs)).toEqual([
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin',
      '/bin',
    ]);
  });

  it('keeps a user folder listed before /usr/bin ahead of Homebrew', () => {
    const custom = fakeProgramFs({ dirs: ['/Users/me/bin', '/opt/homebrew/bin', '/usr/bin'] });
    expect(buildSearchPath({ PATH: '/Users/me/bin:/usr/bin' }, custom)).toEqual([
      '/Users/me/bin',
      '/opt/homebrew/bin',
      '/usr/bin',
    ]);
  });

  it('leaves a Homebrew folder already before /usr/bin where it is', () => {
    const custom = fakeProgramFs({ dirs: ['/usr/local/bin', '/Users/me/bin', '/opt/homebrew/bin', '/usr/bin'] });
    expect(buildSearchPath({ PATH: '/usr/local/bin:/Users/me/bin:/usr/bin' }, custom)).toEqual([
      '/usr/local/bin',
      '/Users/me/bin',
      '/opt/homebrew/bin',
      '/usr/bin',
    ]);
  });

  it('appends the Homebrew folders when PATH has no /usr/bin', () => {
    expect(buildSearchPath({ PATH: '/bin' }, fs)).toEqual(['/bin', '/opt/homebrew/bin', '/usr/local/bin']);
  });

  it('leaves a listed Homebrew folder in place when PATH has no /usr/bin', () => {
    expect(buildSearchPath({ PATH: '/opt/homebrew/bin:/bin' }, fs)).toEqual([
      '/opt/homebrew/bin',
      '/bin',
      '/usr/local/bin',
    ]);
  });

  it('uses only the Homebrew folders when PATH is unset', () => {
    expect(buildSearchPath({}, fs)).toEqual(['/opt/homebrew/bin', '/usr/local/bin']);
  });
});

describe('resolveProgram', () => {
  it('skips a folder or a file that cannot run with the same name', () => {
    const fs = fakeProgramFs({
      dirs: ['/a', '/a/git'],
      files: ['/b/git'],
      executables: ['/c/git'],
    });
    expect(resolveProgram('git', { PATH: '/a:/b:/c' }, fs)).toBe('/c/git');
  });
});
