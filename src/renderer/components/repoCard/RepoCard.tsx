import * as stylex from '@stylexjs/stylex';
import type { RepoDetails, RepoEntry } from '../../../shared/types';
import { upstreamEdgeStyle, upstreamPillStyle, upstreamTone } from '../../repo/upstreamColors';
import { upstreamLabel, upstreamState } from '../../repo/upstreamState';
import { PROJECT_TYPE_LABELS, typeColorStyle } from '../../theme/projectTypeColors';
import { CommitListDisclosure } from '../CommitListDisclosure';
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
    color: 'var(--color-text)',
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-3)',
    minWidth: 0,
  },
  edged: {
    borderInlineStartStyle: 'solid',
    borderInlineStartWidth: 4,
    paddingInlineStart: 'var(--space-4)',
  },
  header: {
    justifyContent: 'space-between',
  },
  title: {
    flexGrow: 1,
    overflow: 'hidden',
  },
  name: {
    fontSize: 'var(--font-size-lg)',
    fontWeight: 'var(--font-weight-semibold)',
  },
  text: {
    fontSize: 'var(--font-size-md)',
  },
  badge: {
    borderRadius: 'var(--radius-pill)',
    flexShrink: 0,
    fontSize: 'var(--font-size-xs)',
    fontWeight: 'var(--font-weight-medium)',
    lineHeight: 'var(--line-height-tight)',
    paddingBlock: 'var(--space-1)',
    paddingInline: 'var(--space-3)',
  },
  error: {
    color: 'var(--color-status-error-fg)',
    fontSize: 'var(--font-size-md)',
  },
});

export interface RepoCardProps {
  entry: RepoEntry;
  /** The clock for relative dates. Tests pass a fixed one. */
  now?: Date;
}

/**
 * Shows one repo from data the scan already sent. The card never runs git and
 * reads no IPC. Its open buttons call the bridge from `OpenersProvider`. Its
 * commit lists call the one from `CommitsProvider`, only when opened. Its note
 * saves through `NotesProvider`. Its Update button calls the one from
 * `FastForwardProvider`, only after a confirmation. A worktree row reads its
 * details through `WorktreeRowsProvider`, only when expanded. The card shows
 * the remote URL as received: the main process strips credentials (ADR-0004
 * clause 7).
 *
 * Every row has a fixed height, so the card keeps its height from the first
 * render: the git details take the rows `GitDetailsSkeleton` reserved, and
 * only the user's expand or collapse changes the height. Commit lists and the
 * note editor open inline through `Disclosure` (ADR-0019 clauses 5 and 6).
 */
export function RepoCard({ entry, now }: RepoCardProps) {
  // A Refresh that fails replaces the last scan's details with the error.
  const details = entry.status === 'error' ? undefined : entry.details;
  const state = details === undefined ? undefined : upstreamState(details);
  const edge = state === undefined ? null : upstreamEdgeStyle(state);
  const tone = state === undefined ? undefined : upstreamTone(state);

  return (
    <article
      data-testid="repo-card"
      data-upstream-state={state}
      data-tone={tone}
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
              data-tone={tone}
              {...stylex.props(styles.badge, upstreamPillStyle(state))}
            >
              {upstreamLabel(state, details)}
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

/**
 * The card's git details in `GIT_DETAILS_ROWS` fixed rows: branch and counts,
 * upstream (with the Update button, any fetch error and the commit lists),
 * last commit, remote, and the worktree heading or an empty row. Only an open
 * commit list adds height, below the upstream row.
 */
export function Details({ entry, details, now }: { entry: RepoEntry; details: RepoDetails; now: Date }) {
  const { head, changes, upstream, lastCommit, remoteUrl, worktrees } = details;
  // Worktree paths reach the renderer in full. Reuse the home folder the main
  // process abbreviated in `displayPath`, so the renderer needs no `os` call.
  const homeDir = homeDirFromDisplayPath(entry.path, entry.displayPath);

  return (
    <div data-testid="git-details" {...stylex.props(rowStyles.stack)}>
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
        <div {...stylex.props(rowStyles.shrink, rowStyles.fit)}>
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
        {upstream !== null &&
          (['ahead', 'behind'] as const).map(
            (side) =>
              upstream[side] > 0 && (
                <CommitListDisclosure
                  key={side}
                  path={entry.path}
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
