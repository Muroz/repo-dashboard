// @vitest-environment jsdom

import '../notes/testDom';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  GroupChangeResult,
  GroupList,
  GroupResult,
  GroupsApi,
  OpenersApi,
  RepoDashboardApi,
  UndoGroupChangeResult,
} from '../../shared/types';
import { App } from '../App';
import { useGroups } from '../hooks/useGroups';
import { NotesProvider } from './EntryNote';
import { FetchHelpProvider } from './FetchHelpDialog';
import { GroupsEditor } from './GroupsEditor';
import { GroupsProvider, UNDO_FAILED_MESSAGE, UNDO_STALE_MESSAGE, useRepoGroups } from './GroupsProvider';
import { OpenersProvider } from './OpenActions';
import * as fx from './repoCard/fixtures';
import { RepoCard } from './repoCard/RepoCard';
import { chooseOption } from './selectTesting';
import { UndoMessage } from './UndoMessage';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const UNDO_MS = 10_000;
const WORK = { id: 'g-work', name: 'Work' };
const SIDE = { id: 'g-side', name: 'Side' };
const STORED: GroupList = { groups: [WORK, SIDE], members: [] };

const changed = (changeToken: string | null, undoMs = UNDO_MS): GroupChangeResult => ({ ok: true, changeToken, undoMs });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * A mocked preload bridge. Every change succeeds with token `t1` unless a test
 * says otherwise. A delete drops the group from the stored list, so the reload
 * after it no longer knows the group's name.
 */
function fakeApi(stored: GroupList = STORED) {
  const state = { stored };
  const api = {
    listGroups: vi.fn(async () => state.stored),
    createGroup: vi.fn(async (_name: string) => changed('t1')),
    renameGroup: vi.fn(async (_id: string, _name: string): Promise<GroupResult> => ({ ok: true })),
    deleteGroup: vi.fn(async (id: string) => {
      state.stored = { ...state.stored, groups: state.stored.groups.filter((group) => group.id !== id) };
      return changed('t1');
    }),
    moveRepoToGroup: vi.fn(async (_realpath: string, _groupId: string | null) => changed('t1')),
    moveGroup: vi.fn(async () => ({ ok: true as const })),
    moveRepos: vi.fn(async (_realpaths: string[], _groupId: string | null) => changed('t1')),
    createGroupWithMembers: vi.fn(async (_name: string, _realpaths: string[]) => changed('t1')),
    undoGroupChange: vi.fn(async (_token: string): Promise<UndoGroupChangeResult> => ({ ok: true })),
  } satisfies GroupsApi;
  return { api, state };
}

type Groups = ReturnType<typeof useRepoGroups>;

/** What the provider gives the components below it, from the latest render. */
let provided: Groups;
let shownGroups: GroupList['groups'] = [];

function Probe() {
  provided = useRepoGroups();
  shownGroups = provided.groups;
  return null;
}

function Harness({ api, children }: { api: GroupsApi; children?: ReactNode }) {
  const groups = useGroups(api);
  return (
    <GroupsProvider value={groups}>
      <Probe />
      {children}
      <UndoMessage />
    </GroupsProvider>
  );
}

const settle = () => act(async () => {});

async function mount(api: GroupsApi, children?: ReactNode) {
  const view = render(<Harness api={api}>{children}</Harness>);
  await settle();
  return view;
}

const call = (run: (groups: Groups) => Promise<unknown>) =>
  act(async () => {
    await run(provided);
  });

const message = () => screen.queryByTestId('undo-message');
const messageText = () => message()?.querySelector('span')?.textContent ?? null;
const undoButton = () => within(message()!).queryByRole<HTMLButtonElement>('button', { name: 'Undo' });

// Only the timeout functions are faked, so promise replies still settle inside `act`.
const fakeTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

describe('the Undo message', () => {
  it.each([
    { change: 'moveRepos', run: (g: Groups) => g.moveRepos(['/code/a', '/code/b', '/code/c'], WORK.id), text: 'Moved 3 repos to Work' },
    { change: 'moveRepos', run: (g: Groups) => g.moveRepos(['/code/a'], null), text: 'Moved 1 repo to Ungrouped' },
    { change: 'createGroup', run: (g: Groups) => g.createGroup('  New  '), text: 'Created group New' },
    { change: 'createGroupWithMembers', run: (g: Groups) => g.createGroupWithMembers('New', ['/code/a']), text: 'Created group New' },
    { change: 'deleteGroup', run: (g: Groups) => g.deleteGroup(SIDE.id), text: 'Deleted group Side' },
  ] as const)('shows one message with Undo after a successful $change ($text)', async ({ change, run, text }) => {
    const { api } = fakeApi();
    await mount(api);
    expect(message()).toBeNull();

    await call(run);
    expect(api[change]).toHaveBeenCalledTimes(1);
    expect(screen.getAllByTestId('undo-message')).toHaveLength(1);
    expect(screen.getByRole('status')).toBe(message());
    expect(messageText()).toBe(text);
    expect(undoButton()?.disabled).toBe(false);
  });

  it.each([
    { change: 'deleteGroup', run: (g: Groups) => g.deleteGroup('g-unknown'), text: 'Deleted group a group' },
    { change: 'moveRepos', run: (g: Groups) => g.moveRepos(['/code/a'], 'g-unknown'), text: 'Moved 1 repo to a group' },
  ] as const)('names a group the renderer does not know "a group" ($change)', async ({ change, run, text }) => {
    const { api } = fakeApi();
    await mount(api);
    await call(run);
    expect(api[change]).toHaveBeenCalledTimes(1);
    expect(messageText()).toBe(text);
  });

  async function mountCard(api: GroupsApi) {
    const openers: OpenersApi = {
      openInVSCode: vi.fn(async () => ({ ok: true as const })),
      revealInFinder: vi.fn(async () => ({ ok: true as const })),
      openTerminal: vi.fn(async () => ({ ok: true as const })),
    };
    await mount(
      api,
      <FetchHelpProvider>
        <OpenersProvider value={openers}>
          <NotesProvider value={{ status: 'ready', texts: new Map(), save: vi.fn() }}>
            <RepoCard entry={fx.cleanWithUpstream} now={fx.NOW} />
          </NotesProvider>
        </OpenersProvider>
      </FetchHelpProvider>,
    );
  }

  const chooseGroup = async (name: string) => {
    await chooseOption(screen.getByRole('combobox', { name: `Group for ${fx.cleanWithUpstream.name}` }), name);
    await settle();
  };

  it("shows one message naming the repo after a move from a card's Group select", async () => {
    const { api } = fakeApi();
    await mountCard(api);
    await chooseGroup('Side');
    expect(api.moveRepoToGroup.mock.calls).toEqual([[fx.cleanWithUpstream.id, SIDE.id]]);
    expect(screen.getAllByTestId('undo-message')).toHaveLength(1);
    expect(messageText()).toBe(`Moved "${fx.cleanWithUpstream.name}" to Side`);
    expect(undoButton()).not.toBeNull();
  });

  it.each([
    { name: 'refused', reply: () => Promise.resolve<GroupChangeResult>({ ok: false, error: 'unknown-group' }) },
    { name: 'failed', reply: () => Promise.reject<GroupChangeResult>(new Error('ipc down')) },
  ])('shows nothing after a $name card move, and keeps an older message', async ({ reply }) => {
    const { api } = fakeApi();
    await mountCard(api);
    api.moveRepoToGroup.mockImplementationOnce(reply);
    await chooseGroup('Side');
    expect(api.moveRepoToGroup).toHaveBeenCalledTimes(1);
    expect(message()).toBeNull();

    await call((g) => g.deleteGroup(WORK.id));
    api.moveRepoToGroup.mockImplementationOnce(reply);
    await chooseGroup('Side');
    expect(api.moveRepoToGroup).toHaveBeenCalledTimes(2);
    expect(messageText()).toBe('Deleted group Work');
    fireEvent.click(undoButton()!);
    expect(api.undoGroupChange.mock.calls).toEqual([['t1']]);
  });

  it.each([
    { change: 'moveRepoToGroup', start: (g: Groups) => g.move('/code/a', WORK.id, 'a') },
    { change: 'moveRepos', start: (g: Groups) => void g.moveRepos(['/code/a'], WORK.id) },
    { change: 'createGroup', start: (g: Groups) => void g.createGroup('Older') },
    { change: 'createGroupWithMembers', start: (g: Groups) => void g.createGroupWithMembers('Older', ['/code/a']) },
    { change: 'deleteGroup', start: (g: Groups) => void g.deleteGroup(SIDE.id) },
  ] as const)('keeps a newer change\'s message when an older $change settles after it', async ({ change, start }) => {
    const { api } = fakeApi();
    const older = deferred<GroupChangeResult>();
    api[change].mockReturnValueOnce(older.promise);
    api.createGroup.mockResolvedValueOnce(changed('t-new'));
    await mount(api);

    act(() => start(provided));
    await call((g) => g.createGroup('Newer'));
    expect(messageText()).toBe('Created group Newer');
    await act(async () => older.resolve(changed('t-old')));

    expect(api[change]).toHaveBeenCalledTimes(change === 'createGroup' ? 2 : 1);
    expect(messageText()).toBe('Created group Newer');
    fireEvent.click(undoButton()!);
    expect(api.undoGroupChange.mock.calls).toEqual([['t-new']]);
  });

  it.each([
    { name: 'refused', reply: { ok: false, error: 'unknown-group' } as const },
    { name: 'changed nothing', reply: { ok: true, changeToken: null, undoMs: 0 } as const },
  ])('shows an older change that settles after a newer one that $name', async ({ reply }) => {
    const { api } = fakeApi();
    const older = deferred<GroupChangeResult>();
    api.deleteGroup.mockReturnValueOnce(older.promise);
    api.moveRepos.mockResolvedValueOnce(reply);
    await mount(api);

    act(() => void provided.deleteGroup(SIDE.id));
    await call((g) => g.moveRepos(['/code/a'], WORK.id));
    expect(message()).toBeNull();
    await act(async () => older.resolve(changed('t-old')));

    expect(messageText()).toBe('Deleted group Side');
    fireEvent.click(undoButton()!);
    expect(api.undoGroupChange.mock.calls).toEqual([['t-old']]);
  });

  it.each([
    { name: 'a refused change', reply: { ok: false, error: 'unknown-group' } as const },
    { name: 'a change that changed nothing', reply: { ok: true, changeToken: null, undoMs: 0 } as const },
  ])('shows nothing after $name, and keeps an older message', async ({ reply }) => {
    const { api } = fakeApi();
    await mount(api);
    api.moveRepos.mockResolvedValueOnce(reply);
    await call((g) => g.moveRepos(['/code/a'], 'gone'));
    expect(message()).toBeNull();

    await call((g) => g.deleteGroup(SIDE.id));
    api.moveRepos.mockResolvedValueOnce(reply);
    await call((g) => g.moveRepos(['/code/a'], WORK.id));
    expect(messageText()).toBe('Deleted group Side');
    fireEvent.click(undoButton()!);
    expect(api.undoGroupChange.mock.calls).toEqual([['t1']]);
  });

  it("stays for main's undoMs and goes once it has passed", async () => {
    fakeTimers();
    const { api } = fakeApi();
    api.deleteGroup.mockResolvedValueOnce(changed('t1', 4_000));
    await mount(api);
    await call((g) => g.deleteGroup(WORK.id));

    await act(async () => void vi.advanceTimersByTime(3_999));
    expect(message()).not.toBeNull();
    await act(async () => void vi.advanceTimersByTime(1));
    expect(message()).toBeNull();
  });

  it('replaces the message with a newer change, whose Undo sends only the new token', async () => {
    fakeTimers();
    const { api } = fakeApi();
    api.deleteGroup.mockResolvedValueOnce(changed('old'));
    api.moveRepos.mockResolvedValueOnce(changed('new'));
    await mount(api);
    await call((g) => g.deleteGroup(SIDE.id));
    await act(async () => void vi.advanceTimersByTime(6_000));
    await call((g) => g.moveRepos(['/code/a', '/code/b'], WORK.id));

    expect(screen.getAllByTestId('undo-message')).toHaveLength(1);
    expect(messageText()).toBe('Moved 2 repos to Work');
    // The first change's time has passed, and only the second's timer counts.
    await act(async () => void vi.advanceTimersByTime(UNDO_MS - 1));
    expect(messageText()).toBe('Moved 2 repos to Work');

    await act(async () => void fireEvent.click(undoButton()!));
    expect(api.undoGroupChange.mock.calls).toEqual([['new']]);
  });

  it('calls undoGroupChange once, disables Undo until the reply, then removes the message and loads the groups again', async () => {
    const { api, state } = fakeApi();
    const reply = deferred<UndoGroupChangeResult>();
    api.undoGroupChange.mockReturnValueOnce(reply.promise);
    await mount(api);
    await call((g) => g.deleteGroup(SIDE.id));
    const loads = api.listGroups.mock.calls.length;

    fireEvent.click(undoButton()!);
    expect(undoButton()?.disabled).toBe(true);
    fireEvent.click(undoButton()!);
    expect(api.undoGroupChange.mock.calls).toEqual([['t1']]);
    expect(api.listGroups).toHaveBeenCalledTimes(loads);

    state.stored = { groups: [WORK], members: [] };
    await act(async () => reply.resolve({ ok: true }));
    expect(message()).toBeNull();
    expect(api.listGroups).toHaveBeenCalledTimes(loads + 1);
    expect(shownGroups).toEqual([WORK]);
  });

  it('shows the stale text with no Undo and changes no group state when main answers STALE', async () => {
    const { api } = fakeApi();
    api.undoGroupChange.mockResolvedValueOnce({ ok: false, error: 'STALE' });
    await mount(api);
    await call((g) => g.deleteGroup(SIDE.id));
    const loads = api.listGroups.mock.calls.length;
    const before = shownGroups;

    await act(async () => void fireEvent.click(undoButton()!));
    expect(messageText()).toBe(UNDO_STALE_MESSAGE);
    expect(UNDO_STALE_MESSAGE).toBe('This change can no longer be undone');
    expect(undoButton()).toBeNull();
    expect(api.listGroups).toHaveBeenCalledTimes(loads);
    expect(shownGroups).toBe(before);
  });

  it('keeps the stale text only until the change\'s undoMs has passed', async () => {
    fakeTimers();
    const { api } = fakeApi();
    api.undoGroupChange.mockResolvedValueOnce({ ok: false, error: 'STALE' });
    await mount(api);
    await call((g) => g.deleteGroup(SIDE.id));
    await act(async () => void fireEvent.click(undoButton()!));
    expect(messageText()).toBe(UNDO_STALE_MESSAGE);
    await act(async () => void vi.advanceTimersByTime(UNDO_MS));
    expect(message()).toBeNull();
  });

  it.each([
    { reply: 'ok', settle: (d: ReturnType<typeof deferred<UndoGroupChangeResult>>) => d.resolve({ ok: true }) },
    { reply: 'STALE', settle: (d: ReturnType<typeof deferred<UndoGroupChangeResult>>) => d.resolve({ ok: false, error: 'STALE' }) },
    { reply: 'a failed call', settle: (d: ReturnType<typeof deferred<UndoGroupChangeResult>>) => d.reject(new Error('ipc down')) },
  ])('ignores an undo reply ($reply) that arrives after a newer change replaced the message', async ({ settle: finish }) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { api } = fakeApi();
    const reply = deferred<UndoGroupChangeResult>();
    api.undoGroupChange.mockReturnValueOnce(reply.promise);
    api.createGroup.mockResolvedValueOnce(changed('t2'));
    await mount(api);
    await call((g) => g.deleteGroup(SIDE.id));
    fireEvent.click(undoButton()!);
    await call((g) => g.createGroup('Next'));

    await act(async () => finish(reply));
    expect(messageText()).toBe('Created group Next');
    expect(undoButton()?.disabled).toBe(false);
  });

  it('shows nothing again when an undo reply arrives after the message timed out', async () => {
    fakeTimers();
    const { api } = fakeApi();
    const reply = deferred<UndoGroupChangeResult>();
    api.undoGroupChange.mockReturnValueOnce(reply.promise);
    await mount(api);
    await call((g) => g.deleteGroup(SIDE.id));
    fireEvent.click(undoButton()!);
    await act(async () => void vi.advanceTimersByTime(UNDO_MS));
    expect(message()).toBeNull();
    await act(async () => reply.resolve({ ok: false, error: 'STALE' }));
    expect(message()).toBeNull();
  });

  it('logs a failed undo call, says so and enables Undo again', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { api } = fakeApi();
    api.undoGroupChange.mockRejectedValueOnce(new Error('ipc down'));
    await mount(api);
    await call((g) => g.deleteGroup(SIDE.id));

    await act(async () => void fireEvent.click(undoButton()!));
    expect(error).toHaveBeenCalledWith('Could not undo the group change', expect.any(Error));
    expect(messageText()).toBe(UNDO_FAILED_MESSAGE);
    expect(undoButton()?.disabled).toBe(false);
    await act(async () => void fireEvent.click(undoButton()!));
    expect(api.undoGroupChange.mock.calls).toEqual([['t1'], ['t1']]);
    expect(message()).toBeNull();
  });

  it('leaves no timer behind when it unmounts', async () => {
    fakeTimers();
    const { api } = fakeApi();
    const view = await mount(api);
    await call((g) => g.deleteGroup(SIDE.id));
    expect(vi.getTimerCount()).toBe(1);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('draws a group name as text, not HTML', async () => {
    const named = { id: 'g-html', name: '<b>x</b>' };
    const { api } = fakeApi({ groups: [named], members: [] });
    await mount(api);
    await call((g) => g.deleteGroup(named.id));
    expect(messageText()).toBe('Deleted group <b>x</b>');
    expect(message()!.querySelector('b')).toBeNull();
  });
});

describe('the groups editor in Settings', () => {
  function Editor({ api }: { api: GroupsApi }) {
    const groups = useGroups(api);
    return (
      <GroupsProvider value={groups}>
        <GroupsEditor groups={groups} />
        <UndoMessage />
      </GroupsProvider>
    );
  }

  it('shows the Undo message after a delete and after an add', async () => {
    const { api } = fakeApi();
    render(<Editor api={api} />);
    await settle();

    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Delete Side' })));
    expect(api.deleteGroup.mock.calls).toEqual([[SIDE.id]]);
    // The reload has dropped Side, and the message still names it.
    expect(screen.queryByRole('button', { name: 'Delete Side' })).toBeNull();
    expect(messageText()).toBe('Deleted group Side');
    expect(undoButton()).not.toBeNull();

    fireEvent.change(screen.getByRole('textbox', { name: 'New group name' }), { target: { value: 'Ops' } });
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Add group' })));
    expect(api.createGroup.mock.calls).toEqual([['Ops']]);
    expect(messageText()).toBe('Created group Ops');
  });

  it('shows no message after a rename', async () => {
    const { api } = fakeApi();
    render(<Editor api={api} />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Rename Work' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'New name for Work' }), { target: { value: 'Job' } });
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    expect(api.renameGroup).toHaveBeenCalledTimes(1);
    expect(message()).toBeNull();
  });

  it('reports a failed save when no GroupsProvider is above it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { api } = fakeApi();
    function Bare() {
      return <GroupsEditor groups={useGroups(api)} />;
    }
    render(<Bare />);
    await settle();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Delete Side' })));
    expect(api.deleteGroup).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Could not save the change. Try again.');
  });
});

describe('the app', () => {
  const pending = () => new Promise<never>(() => {});

  it('shows the message over Settings after a delete there', async () => {
    const { api: groupsApi } = fakeApi();
    const api = new Proxy({} as RepoDashboardApi, {
      get: (_target, name) => {
        if (name in groupsApi) return groupsApi[name as keyof typeof groupsApi];
        if (name === 'onScanEvent' || name === 'onHostCounts' || name === 'onNavigateBack') return () => () => {};
        if (name === 'startScan') return () => {};
        if (name === 'getShowHostCounts' || name === 'getFetchOnRefresh' || name === 'getAllowFastForward') {
          return async () => false;
        }
        if (name === 'getScanSettings') return async () => ({ roots: ['/code'], ignorePatterns: [], skipList: [] });
        if (name === 'getTheme') return async () => 'system';
        if (name === 'plugins') return { list: async () => [], contributions: pending, onCardResult: () => () => {} };
        if (name === 'jobs') return { listJobs: pending, onJobUpdate: () => () => {}, setVisibleJobs: async () => {} };
        return pending;
      },
    });
    render(<App api={api} />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Delete Side' })));

    expect(screen.getAllByTestId('undo-message')).toHaveLength(1);
    expect(messageText()).toBe('Deleted group Side');
    // Mounted once, outside every view, so it shows whichever view is open.
    expect(message()!.closest('[hidden]')).toBeNull();
  });
});
