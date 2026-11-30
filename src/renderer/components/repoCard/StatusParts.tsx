// The branch, file counts and last commit lines that both a repo card and an
// expanded worktree row show.

import * as stylex from '@stylexjs/stylex';
import type { LastCommit, RepoHead, WorkingTreeChanges } from '../../../shared/types';
import { TermLabel } from '../TermLabel';
import { termLookStyle } from '../termLook';
import { formatRelative } from './format';

const mono = termLookStyle('mono');
const muted = termLookStyle('muted');

const styles = stylex.create({
  row: {
    alignItems: 'baseline',
    display: 'flex',
    flexWrap: 'wrap',
    fontSize: 13,
    gap: 8,
  },
});

export function HeadAndChanges({ head, changes }: { head: RepoHead; changes: WorkingTreeChanges }) {
  const clean = changes.staged === 0 && changes.modified === 0 && changes.untracked === 0;
  return (
    <div {...stylex.props(styles.row)}>
      {head.kind === 'branch' ? (
        <TermLabel term="branch" testId="branch">
          {head.name}
        </TermLabel>
      ) : (
        <span data-testid="detached">
          <TermLabel term="detached">Detached</TermLabel> <span {...stylex.props(mono)}>{head.shortHash}</span>
        </span>
      )}
      {clean ? (
        <TermLabel term="clean" testId="clean">
          Clean
        </TermLabel>
      ) : (
        <>
          <TermLabel term="staged" testId="staged">
            {changes.staged} staged
          </TermLabel>
          <TermLabel term="modified" testId="modified">
            {changes.modified} modified
          </TermLabel>
          <TermLabel term="untracked" testId="untracked">
            {changes.untracked} untracked
          </TermLabel>
        </>
      )}
    </div>
  );
}

export function LastCommitLine({ lastCommit, now }: { lastCommit: LastCommit | null; now: Date }) {
  return (
    <div data-testid="commit" {...stylex.props(styles.row)}>
      {lastCommit === null ? (
        <span {...stylex.props(muted)}>No commits yet</span>
      ) : (
        <>
          <span data-testid="commit-subject">{lastCommit.subject}</span>
          <span data-testid="commit-author" {...stylex.props(muted)}>
            {lastCommit.author}
          </span>
          <time data-testid="commit-date" dateTime={lastCommit.date} title={lastCommit.date} {...stylex.props(muted)}>
            {formatRelative(lastCommit.date, now)}
          </time>
        </>
      )}
    </div>
  );
}
