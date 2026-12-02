// How a branch stands against its upstream, from the counts the scan already
// read from `git status --porcelain=v2 --branch`. Under ADR-0008 clause 2,
// every scan fetches when Fetch on refresh is on and never fetches when it is
// off. A repo whose config sets an http or proxy key gets no fetch (ADR-0014).
// So the state is only as fresh as that repo's last fetch.

import type { RepoDetails } from '../../shared/types';

export type UpstreamState = 'none' | 'upToDate' | 'ahead' | 'behind' | 'diverged';

export type UpstreamInput = Pick<RepoDetails, 'head' | 'upstream'>;

export function upstreamState({ head, upstream }: UpstreamInput): UpstreamState {
  if (head.kind === 'detached' || upstream === null) return 'none';
  const { ahead, behind } = upstream;
  if (ahead > 0 && behind > 0) return 'diverged';
  if (behind > 0) return 'behind';
  if (ahead > 0) return 'ahead';
  return 'upToDate';
}

export function upstreamLabel(state: UpstreamState, { upstream }: UpstreamInput): string {
  const ahead = upstream?.ahead ?? 0;
  const behind = upstream?.behind ?? 0;
  switch (state) {
    case 'none':
      return 'No upstream';
    case 'upToDate':
      return 'Up to date';
    case 'ahead':
      return `${ahead} ahead`;
    case 'behind':
      return `${behind} behind`;
    case 'diverged':
      return `${ahead} ahead, ${behind} behind`;
  }
}
