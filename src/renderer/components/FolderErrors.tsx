import * as stylex from '@stylexjs/stylex';
import { useId, useState } from 'react';
import { type FolderError, type FolderErrorGroup, UNMATCHED } from '../store/scanStore';

const styles = stylex.create({
  groups: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    marginBottom: 12,
  },
  group: {
    fontSize: 13,
  },
  heading: {
    fontSize: 13,
    fontWeight: 600,
    margin: 0,
  },
  toggle: {
    backgroundColor: 'transparent',
    borderWidth: 0,
    color: '#8a5300',
    cursor: 'pointer',
    font: 'inherit',
    padding: 0,
    textDecoration: 'underline',
  },
  list: {
    marginBlock: 4,
    paddingInlineStart: 20,
  },
  path: {
    fontFamily: 'ui-monospace, monospace',
  },
});

export interface FolderErrorsProps {
  errors: readonly FolderError[];
}

/** A collapsed line counting a root's unreadable folders, which expands to list them. */
export function FolderErrors({ errors }: FolderErrorsProps) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  if (errors.length === 0) return null;
  const label = errors.length === 1 ? '1 folder could not be read' : `${errors.length} folders could not be read`;
  return (
    <div>
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={() => setExpanded((open) => !open)}
        {...stylex.props(styles.toggle)}
      >
        {label}
      </button>
      {expanded && (
        <ul id={listId} {...stylex.props(styles.list)}>
          {errors.map((error) => (
            <li key={error.path}>
              <span {...stylex.props(styles.path)}>{error.path}</span>: {error.message} ({error.code})
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export interface FolderErrorListProps {
  folderErrors: ReadonlyMap<FolderErrorGroup, readonly FolderError[]>;
}

/** Folder errors under the root each belongs to, then those under no root. */
export function FolderErrorList({ folderErrors }: FolderErrorListProps) {
  const groups = [...folderErrors].filter(([, errors]) => errors.length > 0);
  if (groups.length === 0) return null;
  return (
    <div {...stylex.props(styles.groups)}>
      {groups.map(([group, errors]) => {
        const heading = group === UNMATCHED ? 'Other folders that could not be read' : group;
        return (
          <section key={group === UNMATCHED ? 'unmatched' : `root:${group}`} aria-label={heading} {...stylex.props(styles.group)}>
            <h3 {...stylex.props(styles.heading)}>{heading}</h3>
            <FolderErrors errors={errors} />
          </section>
        );
      })}
    </div>
  );
}
