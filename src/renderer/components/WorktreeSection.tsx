// The "Current worktrees" section of a repo card. Its heading is one fixed row
// with a toggle. The rows show only after the user opens it, so a scan never
// grows a card on its own (ADR-0019 clause 5). The rows sit in one CSS grid,
// so their columns line up (ADR-0020 clause 6), and at most one row is
// expanded at a time (ADR-0020 clause 4, kept by `WorktreeRowsStore`).

import * as stylex from '@stylexjs/stylex';
import { createContext, useContext, useEffect, useId, useState, useSyncExternalStore } from 'react';
import type { RepoEntry, WorktreeInfo } from '../../shared/types';
import { worktreeDisplayPath } from '../../shared/worktreeDisplayPath';
import { createWorktreeRowsStore, type WorktreeRowsStore } from '../store/worktreeRowsStore';
import { controlStyles } from './controlStyles';
import { rowStyles } from './rowLayout';
import { termLookStyle } from './termLook';
import { WorktreeRow } from './WorktreeRow';
import { worktreeGrid } from './worktreeGrid';

const muted = termLookStyle('muted');

const styles = stylex.create({
  heading: {
    fontSize: 'var(--font-size-group-label)',
    fontWeight: 'var(--font-weight-group-label)',
    margin: 0,
  },
  // The empty alt text after `/` keeps the arrow out of the button's
  // accessible name, which stays exactly "Current worktrees".
  sectionToggle: {
    fontWeight: 'inherit',
    '::before': {
      content: '"▸ " / ""',
    },
  },
  sectionToggleOpen: {
    '::before': {
      content: '"▾ " / ""',
    },
  },
});

const WorktreeRowsContext = createContext<WorktreeRowsStore | null>(null);

/**
 * Gives every worktree section below it the store that keeps open rows and
 * their details across a Refresh. `App` builds it from the preload API.
 */
export const WorktreeRowsProvider = WorktreeRowsContext.Provider;

export interface WorktreeSectionProps {
  /** The repo entry. Its `id` is the realpath main looks each worktree up under. */
  entry: RepoEntry;
  worktrees: readonly WorktreeInfo[];
  /** The home folder, shown as `~`; `''` when unknown. */
  home: string;
  now: Date;
}

export function WorktreeSection({ entry, worktrees, home, now }: WorktreeSectionProps) {
  const given = useContext(WorktreeRowsContext);
  // Without a provider the rows still open, and show an error when read.
  const [fallback] = useState(() => (given === null ? createWorktreeRowsStore(null) : null));
  const store = given ?? fallback!;
  const repoId = entry.id;
  const headingId = useId();
  const listId = useId();
  const open = useSyncExternalStore(store.subscribe, () => store.isSectionOpen(repoId));

  useEffect(() => {
    store.sync(repoId, worktrees);
  }, [store, repoId, worktrees]);

  return (
    <section aria-labelledby={headingId} data-testid="worktrees">
      <div {...stylex.props(rowStyles.row)}>
        <h3 id={headingId} {...stylex.props(styles.heading)}>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            data-testid="worktrees-toggle"
            onClick={() => store.toggleSection(repoId)}
            {...stylex.props(
              controlStyles.quiet,
              controlStyles.focusRing,
              styles.sectionToggle,
              open && styles.sectionToggleOpen,
            )}
          >
            Current worktrees
          </button>
        </h3>
        <span data-testid="worktrees-count" {...stylex.props(muted)}>
          ({worktrees.length})
        </span>
      </div>
      {open && (
        <ul id={listId} data-testid="worktree-grid" {...stylex.props(worktreeGrid.grid)}>
          {worktrees.map((worktree, index) => (
            <WorktreeRow
              key={worktree.path}
              repoId={repoId}
              index={index}
              worktree={worktree}
              shownPath={worktreeDisplayPath(repoId, worktree.path, home)}
              summary={entry.worktreeSummaries?.get(worktree.path)}
              stale={entry.detailsStale === true}
              store={store}
              now={now}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
