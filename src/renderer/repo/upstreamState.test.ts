import { describe, expect, it } from 'vitest';
import type { RepoHead, UpstreamStatus } from '../../shared/types';
import { upstreamLabel, upstreamState, type UpstreamInput, type UpstreamState } from './upstreamState';

const branch: RepoHead = { kind: 'branch', name: 'main' };
const counts = (ahead: number, behind: number): UpstreamStatus => ({ name: 'origin/main', ahead, behind });

describe('upstreamState and upstreamLabel', () => {
  it.each<[string, UpstreamInput, UpstreamState, string]>([
    ['detached HEAD', { head: { kind: 'detached', shortHash: 'abc1234' }, upstream: null }, 'none', 'No upstream'],
    ['no upstream', { head: branch, upstream: null }, 'none', 'No upstream'],
    ['0 ahead, 0 behind', { head: branch, upstream: counts(0, 0) }, 'upToDate', 'Up to date'],
    ['2 ahead, 0 behind', { head: branch, upstream: counts(2, 0) }, 'ahead', '2 ahead'],
    ['0 ahead, 3 behind', { head: branch, upstream: counts(0, 3) }, 'behind', '3 behind'],
    ['2 ahead, 3 behind', { head: branch, upstream: counts(2, 3) }, 'diverged', '2 ahead, 3 behind'],
  ])('%s gives %s', (_name, input, state, label) => {
    expect(upstreamState(input)).toBe(state);
    expect(upstreamLabel(state, input)).toBe(label);
  });

  it('gives none for a detached HEAD even when upstream counts are present', () => {
    expect(upstreamState({ head: { kind: 'detached', shortHash: 'abc1234' }, upstream: counts(0, 3) })).toBe('none');
  });
});
