import * as stylex from '@stylexjs/stylex';
import { useRef, useState, type FormEvent } from 'react';
import { MAX_GROUP_NAME_LENGTH, MAX_GROUPS, type GroupResult, type RepoGroup } from '../../shared/types';
import type { GroupsState } from '../hooks/useGroups';
import { controlStyles } from './controlStyles';
import { useRepoGroups } from './GroupsProvider';
import { Button } from './patterns/Button';

const styles = stylex.create({
  list: {
    backgroundColor: 'var(--color-surface-raised)',
    borderColor: 'var(--color-border)',
    borderRadius: 'var(--radius-md)',
    borderStyle: 'solid',
    borderWidth: 1,
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-item)',
    listStyle: 'none',
    margin: 0,
    paddingBlock: 'var(--space-item)',
    paddingInline: 'var(--space-group)',
  },
  row: {
    alignItems: 'center',
    display: 'flex',
    gap: 'var(--space-item)',
    minHeight: 'var(--row-height-md)',
  },
  grow: {
    flexGrow: 1,
    minWidth: 0,
    overflowWrap: 'anywhere',
  },
  button: {
    flexShrink: 0,
  },
  empty: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-md)',
    fontStyle: 'italic',
    margin: 0,
  },
  error: {
    color: 'var(--color-status-error-fg)',
    fontSize: 'var(--font-size-md)',
    margin: 0,
  },
});

const field = [controlStyles.field, controlStyles.focusRing, styles.grow] as const;

const SAVE_FAILED = 'Could not save the change. Try again.';

const MESSAGES: Record<Extract<GroupResult, { ok: false }>['error'], string> = {
  'invalid-name': `Enter a name of 1 to ${MAX_GROUP_NAME_LENGTH} characters.`,
  'duplicate-name': 'A group with that name already exists.',
  limit: `You can have at most ${MAX_GROUPS} groups.`,
  'unknown-group': 'That group no longer exists.',
  // Only a repo move returns this, and the editor moves no repos.
  'unknown-repo': SAVE_FAILED,
};

/**
 * Creates, renames and deletes repo groups. It creates and deletes through
 * `GroupsProvider`, so each of those shows the Undo message.
 */
export function GroupsEditor({ groups }: { groups: GroupsState }) {
  const { createGroup, deleteGroup } = useRepoGroups();
  const [newName, setNewName] = useState('');
  const [editing, setEditing] = useState<RepoGroup | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  // A second click on Delete or Save would otherwise reach main after the
  // first one and report an error for a change that worked.
  const busy = useRef(false);

  const edit = (next: RepoGroup | null) => {
    setEditing(next);
    setMessage(null);
  };
  const closeEdit = (id: string) => setEditing((current) => (current?.id === id ? null : current));

  /** Runs one change at a time. Calls `onDone` if the change succeeds or the group no longer exists. */
  const run = async (change: () => Promise<GroupResult>, onDone: () => void) => {
    if (busy.current) return;
    busy.current = true;
    setMessage(null);
    try {
      const result = await change();
      if (!result.ok) setMessage(MESSAGES[result.error]);
      if (result.ok || result.error === 'unknown-group') onDone();
      if (!result.ok && result.error === 'unknown-group') await groups.reload();
    } catch (error) {
      console.error('Could not change the repo groups', error);
      setMessage(SAVE_FAILED);
    } finally {
      busy.current = false;
    }
  };

  const add = (event: FormEvent) => {
    event.preventDefault();
    void run(() => createGroup(newName), () => setNewName(''));
  };
  const rename = (event: FormEvent, { id, name }: RepoGroup) => {
    event.preventDefault();
    void run(() => groups.renameGroup(id, name), () => closeEdit(id));
  };
  const remove = (id: string) => void run(() => deleteGroup(id), () => closeEdit(id));

  return (
    <>
      {groups.loaded && groups.groups.length === 0 && <p {...stylex.props(styles.empty)}>No groups yet.</p>}
      {groups.groups.length > 0 && (
        <ul aria-label="Groups" {...stylex.props(styles.list)}>
          {groups.groups.map((group) => (
            <li key={group.id}>
              {editing?.id === group.id ? (
                <form onSubmit={(event) => rename(event, editing)} {...stylex.props(styles.row)}>
                  <input
                    type="text"
                    aria-label={`New name for ${group.name}`}
                    autoFocus
                    value={editing.name}
                    onChange={(event) => edit({ id: group.id, name: event.target.value })}
                    {...stylex.props(...field)}
                  />
                  <Button variant="quiet" size="small" type="submit" {...stylex.props(styles.button)}>
                    Save
                  </Button>
                  <Button variant="quiet" size="small" onClick={() => edit(null)} {...stylex.props(styles.button)}>
                    Cancel
                  </Button>
                </form>
              ) : (
                <div {...stylex.props(styles.row)}>
                  <span {...stylex.props(styles.grow)}>{group.name}</span>
                  <Button
                    variant="quiet"
                    size="small"
                    aria-label={`Rename ${group.name}`}
                    onClick={() => edit(group)}
                    {...stylex.props(styles.button)}
                  >
                    Rename
                  </Button>
                  <Button
                    variant="quiet"
                    size="small"
                    aria-label={`Delete ${group.name}`}
                    onClick={() => remove(group.id)}
                    {...stylex.props(styles.button)}
                  >
                    Delete
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={add} {...stylex.props(styles.row)}>
        <input
          type="text"
          aria-label="New group name"
          value={newName}
          onChange={(event) => {
            setNewName(event.target.value);
            setMessage(null);
          }}
          {...stylex.props(...field)}
        />
        <Button variant="secondary" type="submit" {...stylex.props(styles.button)}>
          Add group
        </Button>
      </form>
      {message !== null && (
        <p role="alert" {...stylex.props(styles.error)}>
          {message}
        </p>
      )}
    </>
  );
}
