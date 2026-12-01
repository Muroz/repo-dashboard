// @vitest-environment jsdom

import './notes/testDom';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NoteRecord, RepoDashboardApi, ScanEvent, WorktreeDetailsResult, WorktreeRef } from '../shared/types';
import { App } from './App';

afterEach(cleanup);

// Every async call stays pending, so the test sees only the first render.
const api = new Proxy({} as RepoDashboardApi, {
  get: (_target, name) => {
    if (name === 'onScanEvent') return () => () => {};
    if (name === 'startScan') return () => {};
    return () => new Promise(() => {});
  },
});

describe('App note links', () => {
  it('opens a link in an orphaned note through the preload bridge', async () => {
    const note: NoteRecord = {
      id: 'n1',
      realpath: '/old/app',
      normalizedOriginUrl: null,
      lastKnownPath: '/old/app',
      lastKnownRemote: null,
      text: 'See [docs](https://example.com/docs)',
      updatedAt: '2026-11-01T00:00:00.000Z',
      orphaned: true,
    };
    const openNoteLink = vi.fn(async () => ({ ok: true as const }));
    const withNotes = new Proxy(api, {
      get: (target, name, receiver) => {
        if (name === 'listOrphanedNotes') return async () => [note];
        if (name === 'openNoteLink') return openNoteLink;
        return Reflect.get(target, name, receiver);
      },
    });
    render(<App api={withNotes} />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Views' })).getByRole('button', { name: 'Orphaned notes' }));
    await act(async () => {});
    const link = within(screen.getByTestId('orphan-text')).getByRole('link', { name: 'docs' });
    expect(fireEvent.click(link)).toBe(false);
    expect(openNoteLink).toHaveBeenCalledWith('https://example.com/docs');
  });
});

describe('App worktree rows', () => {
  it('reads a row through the preload bridge and keeps it open across a Refresh', async () => {
    let send: (event: ScanEvent) => void = () => {};
    const getWorktreeDetails = vi.fn(
      async (_ref: WorktreeRef): Promise<WorktreeDetailsResult> => ({
        ok: false,
        code: 'FAILED',
        message: 'git status failed',
      }),
    );
    const withScan = new Proxy(api, {
      get: (target, name, receiver) => {
        if (name === 'onScanEvent') {
          return (listener: (event: ScanEvent) => void) => {
            send = listener;
            return () => {};
          };
        }
        if (name === 'getWorktreeDetails') return getWorktreeDetails;
        return Reflect.get(target, name, receiver);
      },
    });
    const repo = '/code/app';
    const tree = '/code/app-feature';
    const scan = () => {
      send({ type: 'scanStarted', roots: ['/code'] });
      send({ type: 'repoFound', id: repo, name: 'app', path: repo, realpath: repo, displayPath: repo, maybeWorktree: false });
      send({
        type: 'repoDetails',
        id: repo,
        details: {
          head: { kind: 'branch', name: 'main' },
          changes: { staged: 0, modified: 0, untracked: 0 },
          upstream: null,
          lastCommit: null,
          remoteUrl: null,
          worktrees: [{ path: tree, branch: 'feature', prunable: false, missing: false }],
          projectTypes: [],
        },
      });
      send({ type: 'scanFinished' });
    };
    render(<App api={withScan} />);
    act(scan);

    fireEvent.click(screen.getByRole('button', { name: 'Current worktrees (1)' }));
    const toggle =() => screen.getByRole('button', { name: `Details for worktree ${tree}` });
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    await act(async () => fireEvent.click(toggle()));
    expect(getWorktreeDetails.mock.calls).toEqual([[{ repoId: repo, index: 0 }]]);
    expect(screen.getByRole('alert').textContent).toBe('git status failed');

    await act(async () => scan());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(getWorktreeDetails.mock.calls).toEqual([[{ repoId: repo, index: 0 }], [{ repoId: repo, index: 0 }]]);
  });
});

describe('App header', () => {
  it('opens the Legend from the header', () => {
    render(<App api={api} />);
    fireEvent.click(within(screen.getByRole('banner')).getByRole('button', { name: 'Legend' }));
    expect(screen.getByRole('dialog', { name: 'Legend' })).toBeTruthy();
  });
});
