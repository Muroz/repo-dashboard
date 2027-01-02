// @vitest-environment jsdom

import * as stylex from '@stylexjs/stylex';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentType } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OpenResult, OpenTarget, OpenersApi, RepoEntry } from '../../shared/types';
import { NotesProvider } from '../components/EntryNote';
import { FolderOpenIcon, TerminalIcon } from '../components/icons';
import { INSTALL_CODE_MESSAGE, OpenActions, OpenersProvider } from '../components/OpenActions';
import { Button, type ButtonProps } from '../components/patterns/Button';
import type { NotesState } from '../hooks/useNotes';
import * as fx from '../components/repoCard/fixtures';
import { RepoCard } from '../components/repoCard/RepoCard';

function fakeOpeners(result: () => Promise<OpenResult> = async () => ({ ok: true })) {
  return {
    openInVSCode: vi.fn((_target: OpenTarget) => result()),
    revealInFinder: vi.fn((_target: OpenTarget) => result()),
    openTerminal: vi.fn((_target: OpenTarget) => result()),
  } satisfies OpenersApi;
}

const notes: NotesState = { status: 'ready', texts: new Map(), save: vi.fn() };

function renderCard(entry: RepoEntry, openers = fakeOpeners()) {
  render(
    <OpenersProvider value={openers}>
      <NotesProvider value={notes}>
        <RepoCard entry={entry} now={fx.NOW} />
      </NotesProvider>
    </OpenersProvider>,
  );
  const card = screen.getByTestId('repo-card');
  // The worktree section starts closed; open it so its rows render.
  const worktrees = within(card).queryByTestId('worktrees-toggle');
  if (worktrees !== null) fireEvent.click(worktrees);
  return { openers, card };
}

/** Lets the opener promise resolve and React apply the result. */
const settle = () => act(async () => {});

afterEach(cleanup);

/** Finds one action's button inside `scope`. */
type Find = (scope: HTMLElement) => HTMLElement;

const byName =
  (name: string): Find =>
  (scope) =>
    within(scope).getByRole('button', { name });

const openButton: Find = (scope) => within(scope).getByText('Open');

const ICON_ACTIONS = [
  { button: 'Reveal in Finder', find: byName('Reveal in Finder'), method: 'revealInFinder', icon: FolderOpenIcon },
  { button: 'Open Terminal', find: byName('Open Terminal'), method: 'openTerminal', icon: TerminalIcon },
] as const;

const ACTIONS = [{ button: 'Open', find: openButton, method: 'openInVSCode' }, ...ICON_ACTIONS] as const;

/** The svg markup `icon` draws when rendered on its own. */
function markupOf(Icon: ComponentType) {
  const { container, unmount } = render(<Icon />);
  const markup = container.innerHTML;
  unmount();
  return markup;
}

function expectIcon(button: HTMLElement, icon: ComponentType) {
  expect(button.querySelector('svg')?.outerHTML).toBe(markupOf(icon));
}

/** The text `aria-describedby` points at, or null when it points nowhere. */
function descriptionOf(button: HTMLElement) {
  const id = button.getAttribute('aria-describedby');
  return id === null ? null : (document.getElementById(id)?.textContent ?? null);
}

/** The folder name inside the Open button's "Open <folder> in VS Code" name. */
function folderOf(scope: HTMLElement) {
  return /^Open (.*) in VS Code$/.exec(openButton(scope).getAttribute('aria-label') ?? '')?.[1];
}

/** The entry's own actions; worktree rows come after it in the card. */
const entryActions = (card: HTMLElement) => within(card).getAllByTestId('open-actions')[0]!;

// jsdom applies no StyleX CSS, so the size checks look for the atomic classes
// StyleX names after each property and value.
const expectedSize = stylex.create({
  md: { height: 'var(--size-icon-button-md)', width: 'var(--size-icon-button-md)' },
  sm: { height: 'var(--size-icon-button-sm)', width: 'var(--size-icon-button-sm)' },
});

const sizeClasses = (size: 'md' | 'sm') => (stylex.props(expectedSize[size]).className ?? '').split(' ').filter(Boolean);
const hasClasses = (element: Element, classes: string[]) => classes.every((name) => element.classList.contains(name));

function expectSize(button: HTMLElement, size: 'md' | 'sm') {
  const other = size === 'md' ? 'sm' : 'md';
  expect(hasClasses(button, sizeClasses(size))).toBe(true);
  expect(hasClasses(button, sizeClasses(other))).toBe(false);
}

describe('OpenActions on a repo card', () => {
  it.each(ACTIONS)('the entry $button button sends the entry path to $method only', async ({ find, method }) => {
    const { openers, card } = renderCard(fx.withWorktrees);
    fireEvent.click(find(entryActions(card)));
    await settle();

    expect(openers[method]).toHaveBeenCalledTimes(1);
    expect(openers[method]).toHaveBeenCalledWith(fx.withWorktrees.path);
    for (const other of ACTIONS.filter((action) => action.method !== method)) {
      expect(openers[other.method]).not.toHaveBeenCalled();
    }
  });

  it('names the Open button with the folder and the icon buttons with their action', () => {
    const { card } = renderCard(fx.cleanWithUpstream);
    expect(within(card).getByRole('button', { name: 'Open clean in VS Code' })).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Reveal in Finder' })).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Open Terminal' })).toBeTruthy();
  });

  it.each(ICON_ACTIONS)('the entry $button button is a 32px icon button drawing its own icon', ({ find, icon }) => {
    const { card } = renderCard(fx.withWorktrees);
    const button = find(entryActions(card));
    expectSize(button, 'md');
    expectIcon(button, icon);
  });

  it.each(ICON_ACTIONS)('describes each $button button with its own folder', ({ button, find }) => {
    const { card } = renderCard(fx.withWorktrees);
    const scopes = [entryActions(card), ...within(card).getAllByTestId('worktree')];
    const descriptions = scopes.map((scope) => descriptionOf(find(scope)));

    expect(descriptions[0]).toBe(fx.withWorktrees.name);
    expect(descriptions).toEqual(scopes.map(folderOf));
    expect(new Set(descriptions).size).toBe(scopes.length);
    for (const scope of scopes) expect(find(scope).getAttribute('aria-label')).toBe(button);
  });

  it.each([fx.loading, fx.failed])('shows the entry actions before or without details: $status', async (entry) => {
    const { openers, card } = renderCard(entry);
    fireEvent.click(within(entryActions(card)).getByText('Open'));
    await settle();
    expect(openers.openInVSCode).toHaveBeenCalledWith(entry.path);
  });

  it.each(ACTIONS)("each worktree row's $button button sends { repoId, index }, never a path", async ({ find, method }) => {
    const { openers, card } = renderCard(fx.withWorktrees);
    const rows = within(card).getAllByTestId('worktree');
    const worktrees = fx.withWorktrees.details!.worktrees;
    expect(rows).toHaveLength(worktrees.length);

    for (const row of rows) fireEvent.click(find(row));
    await settle();

    // Prunable and missing rows keep their actions too (ADR-0020 clause 5).
    expect(openers[method].mock.calls).toEqual(worktrees.map((_, index) => [{ repoId: fx.withWorktrees.id, index }]));
    for (const [target] of openers[method].mock.calls) expect(Object.keys(target as object)).toEqual(['repoId', 'index']);
  });

  it.each(ICON_ACTIONS)("each worktree row's $button button is a 28px icon button drawing its own icon", ({ find, icon }) => {
    const { card } = renderCard(fx.withWorktrees);
    for (const row of within(card).getAllByTestId('worktree')) {
      const button = find(row);
      expectSize(button, 'sm');
      expectIcon(button, icon);
    }
  });

  it.each(ICON_ACTIONS)('shows "$button" as text only in its tooltip', ({ button, find }) => {
    const { card } = renderCard(fx.withWorktrees);
    expect(within(card).queryAllByText(button)).toEqual([]);
    for (const target of [entryActions(card), ...within(card).getAllByTestId('worktree')]) {
      const icon = find(target);
      expect(icon.textContent).toBe('');
      expect(icon.hasAttribute('title')).toBe(false);
    }

    fireEvent.mouseEnter(find(entryActions(card)));
    const shown = within(card).getAllByText(button);
    expect(shown).toHaveLength(1);
    expect(shown[0]!.getAttribute('role')).toBe('tooltip');
  });
});

describe('OpenActions results', () => {
  function renderActions(openers: OpenersApi) {
    render(
      <OpenersProvider value={openers}>
        <OpenActions target="/code/app" label="app" size="md" />
      </OpenersProvider>,
    );
  }

  const finder = () => screen.getByRole('button', { name: 'Reveal in Finder' });
  const terminal = () => screen.getByRole('button', { name: 'Open Terminal' });

  it('explains how to install the code command when VS Code returns ENOENT', async () => {
    renderActions(fakeOpeners(async () => ({ ok: false, code: 'ENOENT' })));
    fireEvent.click(screen.getByText('Open'));
    await settle();

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(INSTALL_CODE_MESSAGE);
    expect(alert.textContent).toContain("Command Palette → 'Shell Command: Install code command in PATH'");
  });

  it('tells the user to refresh when main rejects the path', async () => {
    renderActions(fakeOpeners(async () => ({ ok: false, code: 'UNKNOWN_PATH' })));
    fireEvent.click(terminal());
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('not in the current scan');
  });

  it.each([
    ['a FAILED result', async (): Promise<OpenResult> => ({ ok: false, code: 'FAILED' })],
    ['a rejected call', async (): Promise<OpenResult> => Promise.reject(new Error('ipc closed'))],
  ])('shows a plain failure for %s', async (_name, result) => {
    renderActions(fakeOpeners(result));
    fireEvent.click(finder());
    await settle();
    expect(screen.getByRole('alert').textContent).toBe('Could not open this folder.');
  });

  it('clears the message once an action succeeds', async () => {
    const results: OpenResult[] = [{ ok: false, code: 'ENOENT' }, { ok: true }];
    renderActions(fakeOpeners(async () => results.shift()!));
    fireEvent.click(screen.getByText('Open'));
    await settle();
    expect(screen.queryByRole('alert')).not.toBeNull();

    fireEvent.click(finder());
    await settle();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['a late failure after a newer success', async (): Promise<OpenResult> => ({ ok: false, code: 'ENOENT' }), { ok: true }, null],
    ['a late rejection after a newer success', async (): Promise<OpenResult> => Promise.reject(new Error('ipc closed')), { ok: true }, null],
    ['a late success after a newer failure', async (): Promise<OpenResult> => ({ ok: true }), { ok: false, code: 'FAILED' }, 'Could not open this folder.'],
  ] as const)('ignores %s', async (_name, staleResult, newResult, expected) => {
    let releaseStale!: () => void;
    const stale = new Promise<void>((resolve) => (releaseStale = resolve)).then(staleResult);
    const results = [stale, Promise.resolve(newResult as OpenResult)];
    renderActions(fakeOpeners(() => results.shift()!));

    fireEvent.click(screen.getByText('Open'));
    fireEvent.click(finder());
    await settle();
    releaseStale();
    await settle();

    expect(screen.queryByRole('alert')?.textContent ?? null).toBe(expected);
  });

  /** The class names `Button` renders with these props and nothing else. */
  function buttonClassName(props: Pick<ButtonProps, 'variant' | 'size'>): string {
    const { container, unmount } = render(<Button {...props}>Sample</Button>);
    const name = container.querySelector('button')!.className;
    unmount();
    return name;
  }

  // Cards and worktree rows both repeat Open, so it is never primary (ADR-0076
  // clauses 13 and 14): secondary on a card, quiet and small on a row.
  it.each<['md' | 'sm', Pick<ButtonProps, 'variant' | 'size'>]>([
    ['md', { variant: 'secondary', size: 'default' }],
    ['sm', { variant: 'quiet', size: 'small' }],
  ])('renders Open at size %s as the Button %o', (size, props) => {
    const expected = buttonClassName(props);
    render(
      <OpenersProvider value={fakeOpeners()}>
        <OpenActions target="/code/app" label="app" size={size} />
      </OpenersProvider>,
    );
    const open = screen.getByRole('button', { name: 'Open app in VS Code' });
    expect(open.className).toBe(expected);
    // The two sizes differ, so each row above checks its own choice.
    expect(buttonClassName({ variant: 'secondary', size: 'default' })).not.toBe(buttonClassName({ variant: 'quiet', size: 'small' }));
  });

  it('fails loudly without a provider rather than rendering dead buttons', () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<OpenActions target="/code/app" label="app" size="md" />)).toThrow('OpenersProvider');
    errorLog.mockRestore();
  });
});
