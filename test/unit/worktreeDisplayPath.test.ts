import { describe, expect, it } from 'vitest';
import { worktreeDisplayPath } from '../../src/shared/worktreeDisplayPath';

const HOME = '/Users/ada';
const REPO = '/Users/ada/Coding/app';

describe('worktreeDisplayPath (ADR-0020 clause 6)', () => {
  it.each([
    ['inside the repo', '/Users/ada/Coding/app/.worktrees/feature', '.worktrees/feature'],
    ['a sibling of the repo, under home', '/Users/ada/Coding/app-feature', '~/Coding/app-feature'],
    ['under home, away from the repo', '/Users/ada/wt/feature', '~/wt/feature'],
    ['outside home', '/Volumes/ext/feature', '/Volumes/ext/feature'],
    ['the repo folder itself', '/Users/ada/Coding/app', '.'],
    ['the home folder itself', '/Users/ada', '~'],
    ['a folder whose name starts like home', '/Users/adam/feature', '/Users/adam/feature'],
    ['inside the repo, with a trailing slash', '/Users/ada/Coding/app/wt/', 'wt'],
  ])('shows a worktree %s as %j', (_name, worktreePath, shown) => {
    expect(worktreeDisplayPath(REPO, worktreePath, HOME)).toBe(shown);
  });

  it('accepts a repo realpath and home with trailing slashes', () => {
    expect(worktreeDisplayPath(`${REPO}/`, `${REPO}/wt`, `${HOME}/`)).toBe('wt');
    expect(worktreeDisplayPath(`${REPO}/`, `${HOME}/wt`, `${HOME}/`)).toBe('~/wt');
  });

  it('leaves the path whole when home is empty', () => {
    expect(worktreeDisplayPath(REPO, '/Users/ada/wt', '')).toBe('/Users/ada/wt');
  });

  it('keeps hostile text as plain text', () => {
    expect(worktreeDisplayPath(REPO, `${REPO}/<img src=x onerror=alert(1)>`, HOME)).toBe('<img src=x onerror=alert(1)>');
  });
});
