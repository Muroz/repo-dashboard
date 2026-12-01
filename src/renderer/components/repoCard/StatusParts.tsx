// The branch, file counts and last commit lines that both a repo card and an
// expanded worktree row show. Each is one fixed-height row from `rowLayout`,
// so long branch names and subjects cut instead of wrapping (ADR-0019 clause 2).

import * as stylex from '@stylexjs/stylex';
import type { LastCommit, RepoHead, WorkingTreeChanges } from '../../../shared/types';
import { rowStyles } from '../rowLayout';
import { TermLabel } from '../TermLabel';
import { termLookStyle } from '../termLook';
import { formatRelative } from './format';

const mono = termLookStyle('mono');
const muted = termLookStyle('muted');

const styles = stylex.create({
  text: {
    fontSize: 'var(--font-size-md)',
  },
});

export function HeadAndChanges({ head, changes }: { head: RepoHead; changes: WorkingTreeChanges }) {
  const clean = changes.staged === 0 && changes.modified === 0 && changes.untracked === 0;
  return (
    <div {...stylex.props(rowStyles.row, styles.text)}>
      {head.kind === 'branch' ? (
        <TermLabel term="branch" testId="branch" truncateTitle={head.name}>
          {head.name}
        </TermLabel>
      ) : (
        <span data-testid="detached" {...stylex.props(rowStyles.fixed)}>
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
    <div data-testid="commit" {...stylex.props(rowStyles.row, styles.text)}>
      {lastCommit === null ? (
        <span {...stylex.props(muted)}>No commits yet</span>
      ) : (
        <>
          <span data-testid="commit-subject" title={lastCommit.subject} {...stylex.props(rowStyles.truncate)}>
            {lastCommit.subject}
          </span>
          <span
            data-testid="commit-author"
            title={lastCommit.author}
            {...stylex.props(muted, rowStyles.truncate)}
          >
            {lastCommit.author}
          </span>
          <time
            data-testid="commit-date"
            dateTime={lastCommit.date}
            title={lastCommit.date}
            {...stylex.props(muted, rowStyles.fixed)}
          >
            {formatRelative(lastCommit.date, now)}
          </time>
        </>
      )}
    </div>
  );
}
