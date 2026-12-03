// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OpenersApi, ProjectType, RepoEntry } from '../../shared/types';
import { PROJECT_TYPE_COLORS } from '../theme/projectTypeColors';
import { NotesProvider } from './EntryNote';
import { OpenersProvider } from './OpenActions';
import { RepoCard } from './repoCard/RepoCard';
import { TypeFilter } from './TypeFilter';

afterEach(cleanup);

const openers: OpenersApi = {
  openInVSCode: vi.fn(async () => ({ ok: true as const })),
  revealInFinder: vi.fn(async () => ({ ok: true as const })),
  openTerminal: vi.fn(async () => ({ ok: true as const })),
};

function entryWithTypes(projectTypes: ProjectType[]): RepoEntry {
  return {
    id: '/code/app',
    name: 'app',
    path: '/code/app',
    displayPath: '/code/app',
    status: 'loaded',
    details: {
      head: { kind: 'branch', name: 'main' },
      changes: { staged: 0, modified: 0, untracked: 0 },
      upstream: null,
      lastCommit: null,
      remoteUrl: null,
      webPageUrl: null,
      worktrees: [],
      projectTypes,
    },
  };
}

/**
 * The colours an element paints with. StyleX puts dynamic values in inline
 * CSS variables, so read those rather than computed styles, which jsdom
 * cannot resolve from StyleX classes.
 */
function paintedColors(element: HTMLElement): string[] {
  const values: string[] = [];
  for (let i = 0; i < element.style.length; i += 1) {
    values.push(element.style.getPropertyValue(element.style.item(i)).trim().toLowerCase());
  }
  return values.sort();
}

describe('TypeFilter', () => {
  it('paints a toggle and a card badge for the same type in the same colours', () => {
    render(
      <OpenersProvider value={openers}>
        <NotesProvider value={{ status: 'ready', texts: new Map(), save: vi.fn() }}>
          <TypeFilter selected={[]} onChange={() => {}} />
          <RepoCard entry={entryWithTypes(['node', 'rust'])} />
        </NotesProvider>
      </OpenersProvider>,
    );

    const rustToggle = screen.getByRole('button', { name: 'Rust' });
    const rustBadge = within(screen.getByTestId('type-badges')).getByText('Rust');
    const { bg, fg } = PROJECT_TYPE_COLORS.rust;
    expect(paintedColors(rustToggle)).toEqual([bg, fg].sort());
    expect(paintedColors(rustBadge)).toEqual(paintedColors(rustToggle));

    const nodeBadge = within(screen.getByTestId('type-badges')).getByText('Node');
    expect(paintedColors(nodeBadge)).toEqual([PROJECT_TYPE_COLORS.node.bg, PROJECT_TYPE_COLORS.node.fg].sort());
    expect(paintedColors(nodeBadge)).not.toEqual(paintedColors(rustBadge));
  });

  it('shows one toggle per type in a fixed order, with aria-pressed from the selection', () => {
    render(<TypeFilter selected={['python']} onChange={() => {}} />);
    const toggles = within(screen.getByRole('group', { name: 'Project type' })).getAllByRole('button');
    expect(toggles.map((t) => t.textContent)).toEqual([
      'Node',
      'Rust',
      'Python',
      'Go',
      'Swift',
      'Java',
      'Kotlin',
      'Ruby',
      'PHP',
      '.NET',
      'Elixir',
    ]);
    expect(toggles.map((t) => t.getAttribute('aria-pressed'))).toEqual(
      toggles.map((_, i) => (i === 2 ? 'true' : 'false')),
    );
  });

  it('adds a type on press and removes it on a second press, keeping the fixed order', () => {
    const onChange = vi.fn();
    const { rerender } = render(<TypeFilter selected={['go']} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Node' }));
    expect(onChange).toHaveBeenLastCalledWith(['node', 'go']);

    rerender(<TypeFilter selected={['node', 'go']} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect(onChange).toHaveBeenLastCalledWith(['node']);
  });
});
