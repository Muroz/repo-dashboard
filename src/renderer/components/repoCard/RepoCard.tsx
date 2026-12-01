import * as stylex from '@stylexjs/stylex';
import type { CommitSide, RepoDetails, RepoEntry } from '../../../shared/types';
import { upstreamEdgeStyle, upstreamPillStyle } from '../../repo/upstreamColors';
import { upstreamLabel, upstreamState, type UpstreamState } from '../../repo/upstreamState';
import { PROJECT_TYPE_LABELS, typeColorStyle } from '../../theme/projectTypeColors';
import { CommitCountButton } from '../CommitListDialog';
import { EntryNote } from '../EntryNote';
import { OpenActions } from '../OpenActions';
import { GIT_DETAILS_ROWS, rowStyles } from '../rowLayout';
import { ErrorRows } from '../skeletons/ErrorRows';
import { GitDetailsSkeleton } from '../skeletons/GitDetailsSkeleton';
import { TermLabel } from '../TermLabel';
import { UpdateButton } from '../UpdateButton';
import { WorktreeList } from '../WorktreeList';
import { termLookStyle } from '../termLook';
import { homeDirFromDisplayPath } from './format';
import { HeadAndChanges, LastCommitLine } from './StatusParts';

const mono = termLookStyle('mono');

const styles = stylex.create({
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    minWidth: 0,
  },
  edged: {
    borderInlineStartStyle: 'solid',
    borderInlineStartWidth: 4,
    paddingInlineStart: 8,
  },
  header: {
    justifyContent: 'space-between',
  },
  title: {
    flexGrow: 1,
    overflow: 'hidden',
  },
  name: {
    fontWeight: 600,
  },
  text: {
    fontSize: 13,
  },
  badge: {
    borderRadius: 4,
    flexShrink: 0,
    fontSize: 11,
    paddingBlock: 1,
    paddingInline: 6,
  },
  error: {
    color: '#b00020',
    fontSize: 13,
  },
});

export interface RepoCardProps {
  entry: RepoEntry;
  /** The clock for relative dates. Tests pass a fixed one. */
  now?: Date;
}

/**
 * Shows one repo from data the scan already sent. The card never runs git and
 * reads no IPC; its open buttons call the bridge from `OpenersProvider` and
 * its ahead and behind counts the one from `CommitsProvider`, only when
 * clicked, and its note saves through `NotesProvider`. Its Update button
 * calls the one from `FastForwardProvider`, only after a confirmation. A worktree
 * row reads its details through `WorktreeRowsProvider`, only when expanded. It shows the
 * remote URL as received: the main process strips credentials (ADR-0004
 * clause 7).
 *
 * Every row has a fixed height, so the card keeps its height from the first
 * render: the git details take the rows `GitDetailsSkeleton` reserved, and
 * only the user's expand or collapse changes the height (ADR-0019).
 */
export function RepoCard({ entry, now }: RepoCardProps) {
  // A Refresh that fails replaces the last scan's details with the error.
  const details = entry.status === 'error' ? undefined : entry.details;
  const state = details === undefined ? undefined : upstreamState(details);
  const edge = state === undefined ? null : upstreamEdgeStyle(state);

  return (
    <article
      data-testid="repo-card"
      data-upstream-state={state}
      {...stylex.props(styles.card, edge !== null && styles.edged, edge)}
    >
      <div {...stylex.props(rowStyles.rowMd, styles.header)}>
        <span {...stylex.props(rowStyles.shrink, styles.title)}>
          <span data-testid="repo-name" title={entry.name} {...stylex.props(rowStyles.truncate, styles.name)}>
            {entry.name}
          </span>
          {details !== undefined && state !== undefined && (
            <span
              data-testid="upstream-pill"
              data-upstream-state={state}
              {...stylex.props(styles.badge, upstreamPillStyle(state))}
            >
              <UpstreamPillLabel state={state} details={details} path={entry.path} now={now} />
            </span>
          )}
          {details !== undefined && details.projectTypes.length > 0 && (
            <span data-testid="type-badges" {...stylex.props(rowStyles.shrink, styles.text)}>
              {details.projectTypes.map((type) => (
                <span key={type} data-testid="type-badge" {...stylex.props(styles.badge, typeColorStyle(type))}>
                  {PROJECT_TYPE_LABELS[type]}
                </span>
              ))}
            </span>
          )}
        </span>
        <OpenActions path={entry.path} label={entry.name} />
      </div>
      <div {...stylex.props(rowStyles.row)}>
        <span data-testid="repo-path" title={entry.displayPath} {...stylex.props(mono, rowStyles.truncate)}>
          {entry.displayPath}
        </span>
      </div>
      {/* An entry with details keeps showing them while a Refresh reads it
          again, so the skeleton shows only before the first result (ADR-0019 clause 5). */}
      {entry.status === 'error' ? (
        <ErrorRows rows={GIT_DETAILS_ROWS} message={entry.error ?? ''} testId="git-details-error" />
      ) : details !== undefined ? (
        <Details entry={entry} details={details} now={now ?? new Date()} />
      ) : (
        <GitDetailsSkeleton />
      )}
      <EntryNote realpath={entry.id} label={entry.name} />
    </article>
  );
}

interface UpstreamPillLabelProps {
  state: UpstreamState;
  details: RepoDetails;
  path: string;
  now: Date | undefined;
}

/**
 * The pill's text, with each ahead or behind count as a button that lists its
 * commits. The text matches `upstreamLabel`.
 */
function UpstreamPillLabel({ state, details, path, now }: UpstreamPillLabelProps) {
  const { upstream } = details;
  if (upstream === null || (state !== 'ahead' && state !== 'behind' && state !== 'diverged')) {
    return <>{upstreamLabel(state, details)}</>;
  }
  const button = (side: CommitSide) => (
    <CommitCountButton
      path={path}
      side={side}
      count={upstream[side]}
      upstreamName={upstream.name}
      {...(now === undefined ? {} : { now })}
    >
      {upstream[side]} {side}
    </CommitCountButton>
  );
  if (state === 'diverged') {
    return (
      <>
        {button('ahead')}, {button('behind')}
      </>
    );
  }
  return button(state);
}

/**
 * The card's git details in `GIT_DETAILS_ROWS` fixed rows: branch and counts,
 * upstream (with the Update button and any fetch error), last commit, remote,
 * and the worktree heading or an empty row.
 */
export function Details({ entry, details, now }: { entry: RepoEntry; details: RepoDetails; now: Date }) {
  const { head, changes, upstream, lastCommit, remoteUrl, worktrees } = details;
  // Worktree paths reach the renderer in full. Reuse the home folder the main
  // process abbreviated in `displayPath`, so the renderer needs no `os` call.
  const homeDir = homeDirFromDisplayPath(entry.path, entry.displayPath);

  return (
    <div data-testid="git-details" {...stylex.props(rowStyles.stack)}>
      <HeadAndChanges head={head} changes={changes} />

      <div {...stylex.props(rowStyles.row, styles.text)}>
        <div data-testid="upstream" {...stylex.props(rowStyles.shrink)}>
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
        <UpdateButton id={entry.id} name={entry.name} details={details} />
        {details.fetchError !== undefined && (
          <span
            data-testid="fetch-error"
            title={details.fetchError}
            {...stylex.props(styles.error, rowStyles.truncate)}
          >
            {details.fetchError}
          </span>
        )}
      </div>

      <LastCommitLine lastCommit={lastCommit} now={now} />

      <div {...stylex.props(rowStyles.row, styles.text)}>
        <div data-testid="remote" {...stylex.props(rowStyles.shrink)}>
          {remoteUrl === null ? (
            <TermLabel term="noRemote">No remote</TermLabel>
          ) : (
            <TermLabel term="remote" truncateTitle={remoteUrl}>
              {remoteUrl}
            </TermLabel>
          )}
        </div>
      </div>

      {worktrees.length > 0 ? (
        <WorktreeList repoId={entry.id} worktrees={worktrees} homeDir={homeDir} now={now} />
      ) : (
        <div aria-hidden="true" {...stylex.props(rowStyles.row)} />
      )}
    </div>
  );
}
