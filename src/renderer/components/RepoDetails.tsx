// The branch, file counts, upstream and last commit of a repo or a worktree.
// The repo card and an expanded worktree row both render this one component,
// so the two never drift apart (ADR-0020 clause 1). Each line is one
// fixed-height row from `rowLayout`, so long text cuts instead of wrapping
// (ADR-0019 clause 2). Only an open commit list adds height.

import * as stylex from '@stylexjs/stylex';
import type {
  LastCommit,
  RepoDetails as RepoDetailsData,
  RepoHead,
  WorkingTreeChanges,
  WorktreeDetails,
} from '../../shared/types';
import { CommitListDisclosure } from './CommitListDisclosure';
import { Disclosure } from './Disclosure';
import { FetchHelpLink } from './FetchHelpLink';
import { formatRelative } from './repoCard/format';
import { rowStyles } from './rowLayout';
import { TermLabel } from './TermLabel';
import { termLookStyle } from './termLook';
import { UpdateButton } from './UpdateButton';

const mono = termLookStyle('mono');
const muted = termLookStyle('muted');

const styles = stylex.create({
  text: {
    fontSize: 'var(--font-size-md)',
  },
  error: {
    color: 'var(--color-status-error-fg)',
    fontSize: 'var(--font-size-md)',
  },
  // Reads as a link in the row text around it, like the commit list triggers.
  detailsTrigger: {
    backgroundColor: {
      default: 'var(--color-transparent)',
      ':hover': 'var(--color-surface-hover)',
    },
    borderRadius: 'var(--radius-sm)',
    borderStyle: 'none',
    color: {
      default: 'var(--color-link)',
      ':hover': 'var(--color-link-hover)',
    },
    fontFamily: 'inherit',
    fontSize: 'inherit',
    padding: 0,
    textDecorationLine: 'underline',
    textDecorationStyle: 'dotted',
  },
  // git's lines can be long and hold no spaces, such as a URL.
  rawLines: {
    fontSize: 'var(--font-size-md)',
    overflowWrap: 'anywhere',
    whiteSpace: 'pre-wrap',
  },
});

/** The fixed message for an `SSH_KEY` fetch failure (ADR-0037 clause 2). */
export const SSH_KEY_MESSAGE = "SSH couldn't use your key for this remote. Adding the key to ssh-agent fixes this.";

/** The repo the Update button acts on. Only the repo card has one. */
export interface UpdateTarget {
  id: string;
  name: string;
  details: RepoDetailsData;
}

export type RepoDetailsProps = {
  details: WorktreeDetails;
  now: Date;
} & (
  | {
      showUpdate: true;
      update: UpdateTarget;
      /** The repo path exactly as the scan sent it, for the commit lists. */
      path: string;
      /** Why the repo's web page, issue list or pull request list did not open, or `null`. */
      webPageError: string | null;
    }
  // A worktree row never offers a fast-forward (ADR-0020 clause 7). It lists
  // no commits either: the commit-list read takes a path, and a worktree row
  // sends main only `{ repoId, index }` (ADR-0020 clause 8).
  | { showUpdate: false }
);

export function RepoDetails(props: RepoDetailsProps) {
  const { details, now } = props;
  const { head, changes, upstream, lastCommit } = details;
  const fetchError = props.showUpdate ? props.update.details.fetchError : undefined;
  const sshKeyFailure = props.showUpdate ? props.update.details.fetchSshKeyFailure : undefined;
  const fetchMessage = sshKeyFailure !== undefined ? SSH_KEY_MESSAGE : fetchError;

  return (
    <div data-testid="repo-details" {...stylex.props(rowStyles.stack)}>
      <HeadAndChanges head={head} changes={changes} />

      <div data-testid="upstream-row" {...stylex.props(rowStyles.disclosureRow, styles.text)}>
        <div data-testid="upstream" {...stylex.props(rowStyles.shrink, rowStyles.fit, rowStyles.lineHeight)}>
          {upstream === null ? (
            <TermLabel term="noUpstream">No upstream</TermLabel>
          ) : (
            <>
              <TermLabel term="upstream" truncateTitle={upstream.name}>
                {upstream.name}
              </TermLabel>
              <TermLabel term="ahead" testId="ahead">
                {upstream.ahead} ahead
              </TermLabel>
              <TermLabel term="behind" testId="behind">
                {upstream.behind} behind
              </TermLabel>
              {/* The app fetches only with Fetch on refresh on (ADR-0008), so the counts can be stale. */}
              <TermLabel term="asOfLastFetch">as of last fetch</TermLabel>
            </>
          )}
        </div>
        {props.showUpdate && (
          <div {...stylex.props(rowStyles.shrink, rowStyles.fit)}>
            <UpdateButton id={props.update.id} name={props.update.name} details={props.update.details} />
            {props.webPageError !== null && (
              <span
                role="alert"
                data-testid="web-page-error"
                title={props.webPageError}
                {...stylex.props(styles.error, rowStyles.truncate)}
              >
                {props.webPageError}
              </span>
            )}
            {/* The link shows because the fetch failed, whatever the message says (ADR-0039 clause 2). */}
            {fetchMessage !== undefined && (
              <div data-testid="fetch-error-box" {...stylex.props(rowStyles.shrink, rowStyles.lineHeight)}>
                <span
                  data-testid="fetch-error"
                  title={fetchMessage}
                  {...stylex.props(styles.error, rowStyles.truncate)}
                >
                  {fetchMessage}
                </span>
                <FetchHelpLink />
              </div>
            )}
          </div>
        )}
        {sshKeyFailure !== undefined && (
          <Disclosure
            label="Details"
            ariaLabel="Details from git"
            triggerTestId="fetch-error-details-button"
            regionTestId="fetch-error-details"
            triggerStyle={styles.detailsTrigger}
            regionStyle={rowStyles.below}
          >
            {/* The lines come from git, ssh and the remote server: text children only (ADR-0037 clause 5). */}
            <div {...stylex.props(styles.rawLines, mono)}>
              {sshKeyFailure.stderrLines.map((line, index) => (
                <div key={index} data-testid="fetch-error-line">
                  {line}
                </div>
              ))}
            </div>
          </Disclosure>
        )}
        {props.showUpdate &&
          upstream !== null &&
          (['ahead', 'behind'] as const).map(
            (side) =>
              upstream[side] > 0 && (
                <CommitListDisclosure
                  key={side}
                  path={props.path}
                  side={side}
                  count={upstream[side]}
                  upstreamName={upstream.name}
                  now={now}
                  regionStyle={rowStyles.below}
                />
              ),
          )}
      </div>

      <LastCommitLine lastCommit={lastCommit} now={now} />
    </div>
  );
}

function HeadAndChanges({ head, changes }: { head: RepoHead; changes: WorkingTreeChanges }) {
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
      <ChangeCounts changes={changes} />
    </div>
  );
}

export function isClean(changes: WorkingTreeChanges): boolean {
  return changes.staged === 0 && changes.modified === 0 && changes.untracked === 0;
}

/** `Clean`, or the staged, modified and untracked counts. A worktree row's changes cell shows it too. */
export function ChangeCounts({ changes }: { changes: WorkingTreeChanges }) {
  return isClean(changes) ? (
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
  );
}

function LastCommitLine({ lastCommit, now }: { lastCommit: LastCommit | null; now: Date }) {
  return (
    <div data-testid="commit" {...stylex.props(rowStyles.row, styles.text)}>
      {lastCommit === null ? (
        <span {...stylex.props(muted)}>No commits yet</span>
      ) : (
        <>
          <span data-testid="commit-subject" title={lastCommit.subject} {...stylex.props(rowStyles.truncate)}>
            {lastCommit.subject}
          </span>
          <span data-testid="commit-author" title={lastCommit.author} {...stylex.props(muted, rowStyles.truncate)}>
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
