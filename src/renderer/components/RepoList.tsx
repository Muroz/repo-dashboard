import * as stylex from '@stylexjs/stylex';
import type { RepoEntry } from '../../shared/types';
import type { RootError } from '../store/scanStore';

const pulse = stylex.keyframes({
  '0%': { opacity: 0.4 },
  '50%': { opacity: 1 },
  '100%': { opacity: 0.4 },
});

const styles = stylex.create({
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    listStyle: 'none',
    margin: 0,
    padding: 0,
  },
  entry: {
    borderColor: '#d0d0d0',
    borderRadius: 6,
    borderStyle: 'solid',
    borderWidth: 1,
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    padding: 12,
  },
  name: {
    fontWeight: 600,
  },
  path: {
    color: '#666',
    fontFamily: 'ui-monospace, monospace',
    fontSize: 12,
  },
  skeleton: {
    animationDuration: '1.2s',
    animationIterationCount: 'infinite',
    animationName: pulse,
    backgroundColor: '#e4e4e4',
    borderRadius: 4,
    height: 12,
    width: '40%',
  },
  error: {
    color: '#b00020',
    fontSize: 13,
  },
  rootErrors: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    marginBottom: 12,
  },
});

export interface RepoListProps {
  entries: readonly RepoEntry[];
  rootErrors: readonly RootError[];
}

export function RepoList({ entries, rootErrors }: RepoListProps) {
  return (
    <section>
      {rootErrors.length > 0 && (
        <div {...stylex.props(styles.rootErrors)}>
          {rootErrors.map((rootError) => (
            <p key={rootError.path} role="alert" {...stylex.props(styles.error)}>
              Cannot scan {rootError.path}: {rootError.message} ({rootError.code})
            </p>
          ))}
        </div>
      )}
      <ul aria-label="Repositories" {...stylex.props(styles.list)}>
        {entries.map((entry) => (
          <li key={entry.id} {...stylex.props(styles.entry)}>
            <span {...stylex.props(styles.name)}>{entry.name}</span>
            <span {...stylex.props(styles.path)}>{entry.displayPath}</span>
            {entry.status === 'loading' && (
              <span role="status" aria-label="Loading details" {...stylex.props(styles.skeleton)} />
            )}
            {entry.status === 'error' && <span {...stylex.props(styles.error)}>{entry.error}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
