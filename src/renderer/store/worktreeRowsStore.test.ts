import { describe, expect, it, vi } from 'vitest';
import type { WorktreeDetails, WorktreeDetailsResult, WorktreeInfo, WorktreeRef } from '../../shared/types';
import { createWorktreeRowsStore } from './worktreeRowsStore';

const REPO = '/code/app';
const OTHER_REPO = '/code/lib';
const tree = (path: string): WorktreeInfo => ({ path, branch: 'b', prunable: false, missing: false });
const A = '/code/app-a';
const B = '/code/app-b';
const C = '/code/app-c';
const LIST = [tree(A), tree(B), tree(C)];

const details: WorktreeDetails = {
  head: { kind: 'branch', name: 'b' },
  changes: { staged: 0, modified: 0, untracked: 0 },
  upstream: null,
  lastCommit: null,
};

/** An api whose reads stay pending until the test settles them. */
function deferredApi() {
  const pending: { ref: WorktreeRef; resolve: (result: WorktreeDetailsResult) => void }[] = [];
  const getWorktreeDetails = vi.fn(
    (ref: WorktreeRef) => new Promise<WorktreeDetailsResult>((resolve) => pending.push({ ref, resolve })),
  );
  const cancelWorktreeDetails = vi.fn(async (_ref: WorktreeRef) => {});
  return { api: { getWorktreeDetails, cancelWorktreeDetails }, pending };
}

const flush = () => new Promise((resolve) => setTimeout(resolve));

describe('opening a worktree row (ADR-0020 clause 4)', () => {
  it.each([
    { name: 'a first read', reload: false },
    { name: 'a read after a scan, with old details shown', reload: true },
  ])('closes the other open row and cancels its read in flight: $name', async ({ reload }) => {
    const { api, pending } = deferredApi();
    const store = createWorktreeRowsStore(api);
    store.sync(REPO, LIST);
    store.toggle(REPO, B);
    if (reload) {
      pending.shift()!.resolve({ ok: true, details });
      await flush();
      // A new scan's list reads the open row again and keeps the old details.
      store.sync(REPO, [...LIST]);
      expect(store.get(REPO, B).details).toEqual({ status: 'loaded', details });
    }

    store.toggle(REPO, C);

    expect(api.cancelWorktreeDetails.mock.calls).toEqual([[{ repoId: REPO, index: 1 }]]);
    expect(store.get(REPO, B)).toEqual({ open: false, details: undefined });
    expect(store.get(REPO, C).open).toBe(true);

    // The cancelled read's late reply never fills the row back in.
    for (const read of pending.filter((p) => p.ref.index === 1)) read.resolve({ ok: true, details });
    await flush();
    expect(store.get(REPO, B)).toEqual({ open: false, details: undefined });

    // Opening it again reads again, and cancels C's read in turn.
    store.toggle(REPO, B);
    expect(api.getWorktreeDetails.mock.calls.at(-1)).toEqual([{ repoId: REPO, index: 1 }]);
    expect(api.cancelWorktreeDetails.mock.calls.at(-1)).toEqual([{ repoId: REPO, index: 2 }]);
    expect(store.get(REPO, C).open).toBe(false);
  });

  it('closes a loaded row without a cancel and keeps its details', async () => {
    const { api, pending } = deferredApi();
    const store = createWorktreeRowsStore(api);
    store.sync(REPO, LIST);
    store.toggle(REPO, A);
    pending[0]!.resolve({ ok: true, details });
    await flush();

    store.toggle(REPO, B);

    expect(api.cancelWorktreeDetails).not.toHaveBeenCalled();
    expect(store.get(REPO, A)).toEqual({ open: false, details: { status: 'loaded', details } });
    // Opening it again shows the kept details and reads nothing.
    store.toggle(REPO, A);
    expect(store.get(REPO, A).open).toBe(true);
    expect(api.getWorktreeDetails).toHaveBeenCalledTimes(2);
  });

  it('leaves the open row of another repo alone', () => {
    const { api } = deferredApi();
    const store = createWorktreeRowsStore(api);
    store.sync(REPO, LIST);
    store.sync(OTHER_REPO, [tree(A)]);
    store.toggle(OTHER_REPO, A);
    store.toggle(REPO, B);

    expect(api.cancelWorktreeDetails).not.toHaveBeenCalled();
    expect(store.get(OTHER_REPO, A).open).toBe(true);
    expect(store.get(REPO, B).open).toBe(true);
  });

  it('closing a row on its own does not cancel or close anything else', () => {
    const { api } = deferredApi();
    const store = createWorktreeRowsStore(api);
    store.sync(REPO, LIST);
    store.toggle(REPO, A);
    store.toggle(REPO, A);
    expect(store.get(REPO, A).open).toBe(false);
    expect(api.cancelWorktreeDetails).not.toHaveBeenCalled();
  });
});

describe('a scan that drops a read in flight', () => {
  it.each([
    { name: 'the worktree is no longer listed', next: [tree(A), tree(C)] },
    { name: 'the worktree is now prunable', next: [tree(A), { ...tree(B), prunable: true }, tree(C)] },
    { name: 'the worktree is now missing', next: [tree(A), { ...tree(B), missing: true }, tree(C)] },
  ])('cancels it by its old index when $name', async ({ next }) => {
    const { api, pending } = deferredApi();
    const store = createWorktreeRowsStore(api);
    store.sync(REPO, LIST);
    store.toggle(REPO, B);

    store.sync(REPO, next);

    expect(api.cancelWorktreeDetails.mock.calls).toEqual([[{ repoId: REPO, index: 1 }]]);
    pending[0]!.resolve({ ok: true, details });
    await flush();
    expect(store.get(REPO, B)).toEqual({ open: false, details: undefined });
  });

  it('cancels the read of a closed row whose details it drops', () => {
    const { api } = deferredApi();
    const store = createWorktreeRowsStore(api);
    store.sync(REPO, LIST);
    store.toggle(REPO, B);
    store.toggle(REPO, B);

    store.sync(REPO, [...LIST]);

    expect(api.cancelWorktreeDetails.mock.calls).toEqual([[{ repoId: REPO, index: 1 }]]);
    expect(store.get(REPO, B)).toEqual({ open: false, details: undefined });
  });

  it('cancels an open row read by its old index before it reads at the new one', () => {
    const { api } = deferredApi();
    const store = createWorktreeRowsStore(api);
    store.sync(REPO, LIST);
    store.toggle(REPO, C);

    store.sync(REPO, [tree(A), tree(C)]);

    expect(api.cancelWorktreeDetails.mock.calls).toEqual([[{ repoId: REPO, index: 2 }]]);
    expect(api.getWorktreeDetails.mock.calls.at(-1)).toEqual([{ repoId: REPO, index: 1 }]);
  });

  it('sends no cancel for a row whose read already settled', async () => {
    const { api, pending } = deferredApi();
    const store = createWorktreeRowsStore(api);
    store.sync(REPO, LIST);
    store.toggle(REPO, B);
    pending[0]!.resolve({ ok: true, details });
    await flush();
    store.toggle(REPO, B);

    store.sync(REPO, [tree(A), tree(C)]);

    expect(api.cancelWorktreeDetails).not.toHaveBeenCalled();
  });
});
