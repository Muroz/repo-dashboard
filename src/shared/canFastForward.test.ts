import { describe, expect, it } from 'vitest';
import { canFastForward, type FastForwardFacts } from './canFastForward';

const onlyBehind = (patch: Partial<FastForwardFacts> = {}): FastForwardFacts => ({
  head: { kind: 'branch', name: 'main' },
  changes: { staged: 0, modified: 0, untracked: 0 },
  upstream: { name: 'origin/main', ahead: 0, behind: 2 },
  ...patch,
});

describe('canFastForward (ADR-0009 clauses 3 and 5)', () => {
  it('is true for a clean branch that is only behind its upstream', () => {
    expect(canFastForward(onlyBehind(), false)).toBe(true);
  });

  it('is true one commit behind', () => {
    expect(canFastForward(onlyBehind({ upstream: { name: 'origin/main', ahead: 0, behind: 1 } }), false)).toBe(true);
  });

  it('still allows untracked files', () => {
    expect(canFastForward(onlyBehind({ changes: { staged: 0, modified: 0, untracked: 4 } }), false)).toBe(true);
  });

  it.each<[string, Partial<FastForwardFacts>]>([
    ['HEAD is detached', { head: { kind: 'detached', shortHash: 'abc1234' } }],
    ['the branch has no upstream', { upstream: null }],
    ['the branch is ahead too', { upstream: { name: 'origin/main', ahead: 1, behind: 2 } }],
    ['the branch is only ahead', { upstream: { name: 'origin/main', ahead: 1, behind: 0 } }],
    ['the branch is up to date', { upstream: { name: 'origin/main', ahead: 0, behind: 0 } }],
    ['a file is staged', { changes: { staged: 1, modified: 0, untracked: 0 } }],
    ['a file is modified', { changes: { staged: 0, modified: 1, untracked: 0 } }],
  ])('is false when %s', (_reason, patch) => {
    expect(canFastForward(onlyBehind(patch), false)).toBe(false);
  });

  it('is false when the repo defines its own filter driver', () => {
    expect(canFastForward(onlyBehind(), true)).toBe(false);
  });
});
