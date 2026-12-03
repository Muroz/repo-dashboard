// @vitest-environment jsdom

import './notes/testDom';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  GroupList,
  NoteRecord,
  RepoDashboardApi,
  RepoGroup,
  ScanEvent,
  WorktreeDetailsResult,
  WorktreeRef,
} from '../shared/types';
import { App } from './App';

afterEach(cleanup);

// Marks where App puts the help provider; the real provider renders nothing of its own while closed.
vi.mock('./components/FetchHelpDialog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./components/FetchHelpDialog')>();
  return {
    ...actual,
    FetchHelpProvider: ({ children }: { children: ReactNode }) => (
      <div data-testid="fetch-help-provider">
        <actual.FetchHelpProvider>{children}</actual.FetchHelpProvider>
      </div>
    ),
  };
});

describe('App help dialog', () => {
  it('wraps all of its content in one FetchHelpProvider', () => {
    render(<App api={api} />);
    const providers = screen.getAllByTestId('fetch-help-provider');
    expect(providers).toHaveLength(1);
    expect(providers[0]!.firstElementChild?.tagName).toBe('MAIN');
  });
});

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
        // The list waits for the first group load before it shows entries.
        if (name === 'listGroups') return async () => ({ groups: [], members: [] });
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
          webPageUrl: null,
          worktrees: [{ path: tree, branch: 'feature', prunable: false, missing: false }],
          projectTypes: [],
        },
      });
      send({ type: 'scanFinished' });
    };
    render(<App api={withScan} />);
    await act(async () => scan());

    fireEvent.click(screen.getByRole('button', { name: 'Current worktrees' }));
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

describe('App web page link', () => {
  it("opens a repo's web page through the preload bridge", async () => {
    let send: (event: ScanEvent) => void = () => {};
    const openRepoWebPage = vi.fn(async () => ({ ok: true as const }));
    const withScan = new Proxy(api, {
      get: (target, name, receiver) => {
        if (name === 'onScanEvent') {
          return (listener: (event: ScanEvent) => void) => {
            send = listener;
            return () => {};
          };
        }
        if (name === 'openRepoWebPage') return openRepoWebPage;
        // The list waits for the first group load before it shows entries.
        if (name === 'listGroups') return async () => ({ groups: [], members: [] });
        return Reflect.get(target, name, receiver);
      },
    });
    const repo = '/code/app';
    render(<App api={withScan} />);
    await act(async () => {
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
          remoteUrl: 'https://github.com/bob/app.git',
          webPageUrl: 'https://github.com/bob/app',
          worktrees: [],
          projectTypes: [],
        },
      });
      send({ type: 'scanFinished' });
    });

    await act(async () => void fireEvent.click(screen.getByTestId('web-page-link')));
    expect(openRepoWebPage.mock.calls).toEqual([[repo]]);
  });
});

describe('App groups', () => {
  it('shows a group added in Settings as a section, and moves a repo into it from its card', async () => {
    let send: (event: ScanEvent) => void = () => {};
    const groups: RepoGroup[] = [];
    let members: GroupList['members'] = [];
    const answers: Partial<RepoDashboardApi> = {
      onScanEvent: (listener) => {
        send = listener;
        return () => {};
      },
      getScanSettings: async () => ({ roots: ['/code'], ignorePatterns: [], skipList: [] }),
      getFetchOnRefresh: async () => false,
      getAllowFastForward: async () => false,
      getShowHostCounts: async () => false,
      getTheme: async () => 'system',
      listGroups: async () => ({ groups: [...groups], members }),
      createGroup: async (name) => {
        groups.push({ id: 'g1', name });
        return { ok: true };
      },
      moveRepoToGroup: async (realpath, groupId) => {
        members = groupId === null ? [] : [{ realpath, groupId }];
        return { ok: true };
      },
    };
    render(<App api={new Proxy(api, { get: (target, name) => Reflect.get(answers, name) ?? Reflect.get(target, name) })} />);
    await act(async () => {
      send({ type: 'scanStarted', roots: ['/code'] });
      send({ type: 'repoFound', id: '/code/app', name: 'app', path: '/code/app', realpath: '/code/app', displayPath: '/code/app', maybeWorktree: false });
      send({ type: 'scanFinished' });
    });
    expect(screen.queryByTestId('repo-section')).toBeNull();

    const nav = within(screen.getByRole('navigation', { name: 'Views' }));
    fireEvent.click(nav.getByRole('button', { name: 'Settings' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'New group name' }), { target: { value: 'Work' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Add group' })));

    fireEvent.click(nav.getByRole('button', { name: 'Repos' }));
    expect(screen.getByRole('button', { name: 'Work (0)' })).toBeTruthy();

    await act(async () => void fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), { target: { value: 'g1' } }));
    expect(screen.getByRole('button', { name: 'Work (1)' })).toBeTruthy();
  });
});

describe('App header', () => {
  it('opens the Settings view from the gear button', () => {
    render(<App api={api} />);
    const settingsView = () => screen.getByText('Loading settings…').closest('[hidden]');
    expect(settingsView()).not.toBeNull();
    const button = within(screen.getByRole('banner')).getByRole('button', { name: 'Settings' });
    expect(button.getAttribute('aria-current')).toBeNull();

    fireEvent.click(button);
    expect(settingsView()).toBeNull();
    expect(button.getAttribute('aria-current')).toBe('page');
    expect(button.querySelector('svg')).not.toBeNull();
  });

  it('opens the Legend dialog from the info button', () => {
    render(<App api={api} />);
    const button = within(screen.getByRole('banner')).getByRole('button', { name: 'Legend' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(button);
    expect(screen.getByRole('dialog', { name: 'Legend' })).toBeTruthy();
    expect(button.querySelector('svg')).not.toBeNull();
  });

  it('shows Settings and Legend only in their tooltips', () => {
    render(<App api={api} />);
    const header = within(screen.getByRole('banner'));
    expect(header.queryByText('Settings')).toBeNull();
    expect(header.queryByText('Legend')).toBeNull();
    expect(screen.getByRole('banner').textContent).not.toMatch(/Settings|Legend/);

    for (const name of ['Settings', 'Legend']) {
      const button = header.getByRole('button', { name });
      fireEvent.mouseEnter(button);
      expect(header.getByRole('tooltip').textContent).toBe(name);
      fireEvent.mouseLeave(button);
      expect(header.queryByRole('tooltip')).toBeNull();
    }
  });
});
