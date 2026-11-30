// What the repo list shows in place of entries when a scan finds none: a
// prompt to add a root folder, or a note that the roots hold no repos.
// `selectListView` in `src/renderer/selectors/listView.ts` picks which.

import * as stylex from '@stylexjs/stylex';
import { useState } from 'react';

const styles = stylex.create({
  box: {
    alignItems: 'flex-start',
    borderColor: '#d0d0d0',
    borderRadius: 6,
    borderStyle: 'dashed',
    borderWidth: 1,
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
    padding: 24,
  },
  heading: {
    fontSize: 16,
    margin: 0,
  },
  text: {
    color: '#555',
    fontSize: 14,
    margin: 0,
  },
  path: {
    fontFamily: 'ui-monospace, monospace',
    fontSize: 13,
    overflowWrap: 'anywhere',
  },
  actions: {
    alignItems: 'center',
    display: 'flex',
    gap: 12,
  },
  button: {
    cursor: 'pointer',
    font: 'inherit',
    paddingBlock: 6,
    paddingInline: 12,
  },
  error: {
    color: '#b00020',
    fontSize: 13,
    margin: 0,
  },
});

export interface RepoListEmptyStateProps {
  kind: 'add-root' | 'no-repos';
  /** The roots of the last scan, all missing when `kind` is `add-root`; may be empty. */
  roots: readonly string[];
  /** Opens the native folder picker. Resolves to the new roots, or `null` on cancel. */
  onAddRoot(): Promise<string[] | null>;
  onOpenSettings(): void;
}

export function RepoListEmptyState({ kind, roots, onAddRoot, onOpenSettings }: RepoListEmptyStateProps) {
  const [picking, setPicking] = useState(false);
  const [failed, setFailed] = useState(false);

  const settingsLink = (
    <a
      href="#settings"
      onClick={(event) => {
        event.preventDefault();
        onOpenSettings();
      }}
    >
      Open Settings
    </a>
  );

  if (kind === 'no-repos') {
    return (
      <section aria-label="No repositories" {...stylex.props(styles.box)}>
        <h2 {...stylex.props(styles.heading)}>No repositories found in your roots</h2>
        <p {...stylex.props(styles.text)}>
          The scan read every root folder and found no git repos. Add another root folder or check your ignore
          patterns and skip list.
        </p>
        <div {...stylex.props(styles.actions)}>{settingsLink}</div>
      </section>
    );
  }

  const addRoot = async () => {
    setPicking(true);
    setFailed(false);
    try {
      // On success main saves the root and starts a scan, whose repos replace
      // this view. A cancel resolves to `null` and changes nothing.
      await onAddRoot();
    } catch (error) {
      console.error('Could not add root', error);
      setFailed(true);
    } finally {
      setPicking(false);
    }
  };

  return (
    <section aria-label="Add a root folder" {...stylex.props(styles.box)}>
      <h2 {...stylex.props(styles.heading)}>Add a root folder to get started</h2>
      {roots.length === 0 ? (
        <p {...stylex.props(styles.text)}>You have no root folders. Add a root folder to scan it for git repos.</p>
      ) : (
        <p {...stylex.props(styles.text)}>
          {roots.length === 1 ? 'Your root folder does not exist: ' : 'None of your root folders exist: '}
          <span {...stylex.props(styles.path)}>{roots.join(', ')}</span>. Add a root folder to scan it for git repos.
        </p>
      )}
      <div {...stylex.props(styles.actions)}>
        <button type="button" disabled={picking} onClick={() => void addRoot()} {...stylex.props(styles.button)}>
          Add root folder
        </button>
        {settingsLink}
      </div>
      {failed && <p role="alert" {...stylex.props(styles.error)}>Could not add the folder. Try again.</p>}
    </section>
  );
}
