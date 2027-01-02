import * as stylex from '@stylexjs/stylex';
import { useId, useState } from 'react';
import { type FolderError, type FolderErrorGroup, UNMATCHED } from '../store/scanStore';
import { controlStyles } from './controlStyles';

const styles = stylex.create({
  groups: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-item)',
    marginBottom: 'var(--space-group)',
  },
  group: {
    backgroundColor: 'var(--color-status-warning-bg)',
    borderRadius: 'var(--radius-md)',
    color: 'var(--color-status-warning-fg)',
    fontSize: 'var(--font-size-md)',
    paddingBlock: 'var(--space-item)',
    paddingInline: 'var(--space-group)',
  },
  heading: {
    fontSize: 'var(--font-size-group-label)',
    fontWeight: 'var(--font-weight-group-label)',
    margin: 0,
  },
  toggle: {
    backgroundColor: {
      default: 'var(--color-transparent)',
      ':hover': 'var(--color-surface-hover)',
    },
    borderRadius: 'var(--radius-sm)',
    borderWidth: 0,
    color: 'inherit',
    cursor: 'pointer',
    fontFamily: 'inherit',
    fontSize: 'inherit',
    padding: 0,
    textDecorationLine: 'underline',
  },
  list: {
    marginBlock: 'var(--space-item)',
    paddingInlineStart: 'var(--space-section)',
  },
  path: {
    fontFamily: 'var(--font-family-mono)',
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
        {...stylex.props(styles.toggle, controlStyles.focusRing)}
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
