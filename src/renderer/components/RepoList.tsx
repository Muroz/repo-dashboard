import * as stylex from '@stylexjs/stylex';
import type { RepoEntry } from '../../shared/types';
import type { RootError } from '../store/scanStore';
import { RepoCard } from './repoCard/RepoCard';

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
    padding: 12,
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
            <RepoCard entry={entry} />
          </li>
        ))}
      </ul>
    </section>
  );
}
