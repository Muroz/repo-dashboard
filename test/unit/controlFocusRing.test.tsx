// @vitest-environment jsdom
// ADR-0017 clause 7 for the controls that e2e/focusRing.spec.ts does not tab
// through: the empty state, the unreadable-folder list, the note buttons, the
// commit-list triggers and the Update dialog. jsdom applies no StyleX CSS, so
// the test checks that each control carries the atomic classes of
// `controlStyles.focusRing`. StyleX names an atomic class after its property,
// value and pseudo-class, so a control that draws the same ring another way,
// such as `Disclosure`'s trigger, carries the same classes.

import '../../src/renderer/notes/testDom';
import * as stylex from '@stylexjs/stylex';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OpenersApi } from '../../src/shared/types';
import { controlStyles } from '../../src/renderer/components/controlStyles';
import { NotesProvider } from '../../src/renderer/components/EntryNote';
import { FolderErrors } from '../../src/renderer/components/FolderErrors';
import { OpenersProvider } from '../../src/renderer/components/OpenActions';
import * as fx from '../../src/renderer/components/repoCard/fixtures';
import { HostCountsProvider, RepoCard } from '../../src/renderer/components/repoCard/RepoCard';
import { RepoListEmptyState } from '../../src/renderer/components/RepoListEmptyState';
import { FastForwardProvider } from '../../src/renderer/components/UpdateButton';
import { readTokenBlocks, resolveToken, themeTokens } from './helpers/parseTokens';

afterEach(cleanup);

const classesOf = (props: { className?: string | undefined }) => (props.className ?? '').split(' ').filter(Boolean);

const RING = classesOf(stylex.props(controlStyles.focusRing));
const expected = stylex.create({ overlay: { backgroundColor: 'var(--color-overlay)' } });
const OVERLAY = classesOf(stylex.props(expected.overlay));

const INTERACTIVE = 'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])';

/**
 * Every keyboard-reachable control on the page, by name. It skips the empty
 * spans Radix places around an open dialog to keep Tab inside it.
 */
function controls(): { name: string; ringed: boolean }[] {
  return [...document.body.querySelectorAll<HTMLElement>(INTERACTIVE)]
    .filter((element) => !element.hasAttribute('data-radix-focus-guard'))
    .map((element) => ({
      name: element.getAttribute('aria-label') ?? (element.textContent ?? '').trim(),
      ringed: RING.every((name) => element.classList.contains(name)),
    }));
}

const openers: OpenersApi = {
  openInVSCode: vi.fn(async () => ({ ok: true as const })),
  revealInFinder: vi.fn(async () => ({ ok: true as const })),
  openTerminal: vi.fn(async () => ({ ok: true as const })),
};

function card(entry: typeof fx.behindOnly, note: string): ReactNode {
  return (
    <OpenersProvider value={openers}>
      <NotesProvider value={{ status: 'ready', texts: new Map([[entry.id, note]]), save: vi.fn() }}>
        <FastForwardProvider value={{ api: { fastForward: vi.fn() }, enabled: true, onUpdated: vi.fn() }}>
          <RepoCard entry={entry} now={fx.NOW} />
        </FastForwardProvider>
      </NotesProvider>
    </OpenersProvider>
  );
}

describe('focus ring on every in-scope control', () => {
  it('reads four ring classes from controlStyles', () => {
    expect(RING).toHaveLength(4);
    expect(OVERLAY).toHaveLength(1);
  });

  it.each<[string, () => void, string[]]>([
    [
      'empty state with no roots',
      () => render(<RepoListEmptyState kind="add-root" roots={[]} onAddRoot={vi.fn()} onOpenSettings={vi.fn()} />),
      ['Add root folder', 'Open Settings'],
    ],
    [
      'empty state with no repos',
      () => render(<RepoListEmptyState kind="no-repos" roots={['/code']} onAddRoot={vi.fn()} onOpenSettings={vi.fn()} />),
      ['Open Settings'],
    ],
    [
      'unreadable-folder list',
      () => render(<FolderErrors errors={[{ path: '/code/locked', code: 'EACCES', message: 'permission denied' }]} />),
      ['1 folder could not be read'],
    ],
    [
      'card with a behind commit list, a note and the Update dialog',
      () => {
        render(card(fx.behindOnly, 'Ship it'));
        fireEvent.click(screen.getByTestId('update-button'));
      },
      [
        'Commits behind origin/main',
        `Edit note for ${fx.behindOnly.name}`,
        `View note for ${fx.behindOnly.name}`,
        `Update ${fx.behindOnly.name}`,
        'Cancel',
        'Update',
      ],
    ],
    [
      'card with an ahead commit list and no note',
      () => render(card(fx.aheadOnly, '')),
      ['Commits ahead of origin/main', `Add note for ${fx.aheadOnly.name}`],
    ],
    [
      'card with issue and pull request counts',
      () => {
        const { id } = fx.upToDate;
        const message = { scanId: 1, realpath: id, remoteUrl: null, result: { kind: 'OK', issues: 4, pulls: 2 } } as const;
        render(<HostCountsProvider value={new Map([[id, message]])}>{card(fx.upToDate, '')}</HostCountsProvider>);
      },
      ['Issues 4', 'Pull requests 2'],
    ],
    [
      'card with its worktree section open',
      () => {
        render(card(fx.withWorktrees, ''));
        fireEvent.click(screen.getByRole('button', { name: 'Current worktrees' }));
      },
      [
        'Current worktrees',
        'Details for worktree ~/Coding/with-worktrees-feature',
        'Details for worktree ~/Coding/with-worktrees-gone',
        'Open worktree ~/Coding/with-worktrees-feature in VS Code',
        'Reveal in Finder',
        'Open Terminal',
      ],
    ],
  ])('%s', (_name, setup, names) => {
    setup();
    const found = controls();
    expect(found.map((control) => control.name)).toEqual(expect.arrayContaining(names));
    expect(found.filter((control) => !control.ringed).map((control) => control.name)).toEqual([]);
  });

  it('rings the note editor text field', () => {
    render(card(fx.behindOnly, 'Ship it'));
    fireEvent.click(screen.getByRole('button', { name: `Edit note for ${fx.behindOnly.name}` }));
    const field = screen.getByRole('textbox', { name: `Note for ${fx.behindOnly.name}` });
    expect(RING.filter((name) => !field.classList.contains(name))).toEqual([]);
  });

  it('dims the page behind the Update dialog with the overlay token', () => {
    render(card(fx.behindOnly, ''));
    fireEvent.click(screen.getByTestId('update-button'));
    const overlays = [...document.body.querySelectorAll<HTMLElement>('*')].filter((element) =>
      OVERLAY.every((name) => element.classList.contains(name)),
    );
    expect(overlays).toHaveLength(1);
  });

  // The overlay can't reuse `--color-shadow`: at 8% opacity in light it is too
  // faint to set a modal apart.
  it.each(['light', 'dark'] as const)('the %s overlay token is at least 30% opaque', (theme) => {
    const value = resolveToken(themeTokens(readTokenBlocks(), theme), '--color-overlay');
    const alpha = /\/\s*([\d.]+)\s*\)$/.exec(value)?.[1];
    expect(Number(alpha)).toBeGreaterThanOrEqual(0.3);
  });
});
