// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ListPrefs, OpenersApi, ProjectType, RepoEntry } from '../../shared/types';
import { useListPrefs } from '../hooks/useListPrefs';
import { selectAvailableTypes, selectSizingTypes } from '../selectors/repoList';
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

/** The folded-section calls `useListPrefs` also makes, which these tests don't check. */
const NO_FOLDS_API = {
  getFoldedSections: vi.fn(async (): Promise<string[]> => []),
  setFoldedSections: vi.fn(async (keys: string[]) => ({ ok: true as const, list: keys })),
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
      normalizedRemoteUrl: null,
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

const toggleButtons = () => within(screen.getByRole('group', { name: 'Project type' })).queryAllByRole('button');

describe('TypeFilter', () => {
  it('paints a toggle and a card badge for the same type in the same colours', () => {
    render(
      <OpenersProvider value={openers}>
        <NotesProvider value={{ status: 'ready', texts: new Map(), save: vi.fn() }}>
          <TypeFilter lastFinishedScanRepos={[entryWithTypes(['node', 'rust'])]} selected={[]} onChange={() => {}} />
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

  it('renders a toggle only for each available type, in the fixed order, with aria-pressed from the selection', () => {
    const repos = [entryWithTypes(['python', 'node']), entryWithTypes(['dotnet'])];
    render(<TypeFilter lastFinishedScanRepos={repos} selected={['python']} onChange={() => {}} />);
    const toggles = toggleButtons();
    expect(toggles.map((t) => t.textContent)).toEqual(['Node', 'Python', '.NET']);
    expect(toggles.map((t) => t.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false']);
    expect(toggles.map((t) => t.dataset.testid)).toEqual(
      selectAvailableTypes(repos, ['python']).map(({ type }) => `type-toggle-${type}`),
    );
  });

  it('renders no toggle when no repo has a type and nothing is saved', () => {
    render(<TypeFilter lastFinishedScanRepos={[entryWithTypes([])]} selected={[]} onChange={() => {}} />);
    expect(toggleButtons()).toEqual([]);
  });

  it('adds a type on press and removes it on a second press, keeping the fixed order', () => {
    const onChange = vi.fn();
    const repos = [entryWithTypes(['node', 'go'])];
    const { rerender } = render(<TypeFilter lastFinishedScanRepos={repos} selected={['go']} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Node' }));
    expect(onChange).toHaveBeenLastCalledWith(['node', 'go']);

    rerender(<TypeFilter lastFinishedScanRepos={repos} selected={['node', 'go']} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect(onChange).toHaveBeenLastCalledWith(['node']);
  });

  it('sizes the row with one inert hidden label per type, which leaves the toggles working', () => {
    const onChange = vi.fn();
    render(<TypeFilter lastFinishedScanRepos={[entryWithTypes(['node', 'go'])]} selected={[]} onChange={onChange} />);
    const sizing = screen.getByTestId('type-filter-sizing');
    expect(sizing.getAttribute('aria-hidden')).toBe('true');
    expect(sizing.parentElement).toBe(screen.getByTestId('type-filter-row'));
    expect(sizing.querySelectorAll('span')).toHaveLength(selectSizingTypes().length);
    expect([...sizing.children].map((label) => label.tagName)).toEqual(selectSizingTypes().map(() => 'SPAN'));
    for (const role of ['button', 'checkbox', 'switch']) {
      expect(within(sizing).queryAllByRole(role, { hidden: true })).toEqual([]);
    }
    // `tabIndex` is -1 for every element that Tab can't reach.
    expect([sizing, ...sizing.querySelectorAll<HTMLElement>('*')].filter((el) => el.tabIndex >= 0)).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect(onChange.mock.calls).toEqual([[['go']]]);
  });

  it('keeps a saved Ruby selection with no Ruby repo as a pressed toggle until the user clears it', async () => {
    const saved: ListPrefs = { sort: 'name', filter: 'all', typeFilter: ['ruby'] };
    const api = {
      getListPrefs: vi.fn(async () => saved),
      updateListPrefs: vi.fn(async (patch: Partial<ListPrefs>) => ({ ...saved, ...patch })),
      ...NO_FOLDS_API,
    };
    const repos = [entryWithTypes(['node'])];
    let selection: readonly ProjectType[] = [];
    function Harness() {
      const { prefs, updatePrefs: update } = useListPrefs(api);
      selection = prefs.typeFilter;
      return (
        <TypeFilter
          lastFinishedScanRepos={repos}
          selected={prefs.typeFilter}
          onChange={(typeFilter) => update({ typeFilter })}
        />
      );
    }
    render(<Harness />);
    await act(async () => {});

    const ruby = screen.getByRole('button', { name: 'Ruby' });
    expect(ruby.getAttribute('aria-pressed')).toBe('true');
    expect(selection).toEqual(['ruby']);
    expect(toggleButtons().map((t) => t.textContent)).toEqual(['Node', 'Ruby']);

    fireEvent.click(ruby);
    expect(selection).toEqual([]);
    expect(api.updateListPrefs).toHaveBeenLastCalledWith({ typeFilter: [] });
    expect(screen.queryByRole('button', { name: 'Ruby' })).toBeNull();
    expect(toggleButtons().map((t) => t.textContent)).toEqual(['Node']);
  });
});

describe('useListPrefs type filter on load', () => {
  const load = async (typeFilter: unknown) => {
    const saved = { sort: 'lastCommit', filter: 'changes', typeFilter } as ListPrefs;
    const api = {
      getListPrefs: vi.fn(async () => saved),
      updateListPrefs: vi.fn(async () => saved),
      ...NO_FOLDS_API,
    };
    const { result } = renderHook(() => useListPrefs(api));
    await act(async () => {});
    return result.current.prefs;
  };

  it('ignores saved values that are not a ProjectType and keeps the rest, absent or not', async () => {
    const prefs = await load(['cobol', 'ruby', 42, null, 'Node', 'go']);
    expect(prefs).toEqual({ sort: 'lastCommit', filter: 'changes', typeFilter: ['ruby', 'go'] });
  });

  it('turns a saved type filter that is not a list into no selection', async () => {
    expect((await load('ruby')).typeFilter).toEqual([]);
  });
});
