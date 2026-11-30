import * as stylex from '@stylexjs/stylex';
import type { CommitSide, RepoDetails, RepoEntry, WorktreeInfo } from '../../../shared/types';
import { upstreamEdgeStyle, upstreamPillStyle } from '../../repo/upstreamColors';
import { upstreamLabel, upstreamState, type UpstreamState } from '../../repo/upstreamState';
import { PROJECT_TYPE_LABELS, typeColorStyle } from '../../theme/projectTypeColors';
import { CommitCountButton } from '../CommitListDialog';
import { EntryNote } from '../EntryNote';
import { OpenActions } from '../OpenActions';
import { TermLabel } from '../TermLabel';
import { UpdateButton } from '../UpdateButton';
import { termLookStyle } from '../termLook';
import { abbreviateHome, formatRelative, homeDirFromDisplayPath } from './format';

const mono = termLookStyle('mono');
const muted = termLookStyle('muted');

const pulse = stylex.keyframes({
  '0%': { opacity: 0.4 },
  '50%': { opacity: 1 },
  '100%': { opacity: 0.4 },
});

const styles = stylex.create({
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
  },
  edged: {
    borderInlineStartStyle: 'solid',
    borderInlineStartWidth: 4,
    paddingInlineStart: 8,
  },
  header: {
    alignItems: 'center',
    display: 'flex',
    flexWrap: 'wrap',
    gap: 8,
    justifyContent: 'space-between',
  },
  title: {
    alignItems: 'center',
    display: 'flex',
    flexWrap: 'wrap',
    gap: 8,
  },
  name: {
    fontWeight: 600,
  },
  row: {
    alignItems: 'baseline',
    display: 'flex',
    flexWrap: 'wrap',
    fontSize: 13,
    gap: 8,
  },
  badge: {
    borderRadius: 4,
    fontSize: 11,
    paddingBlock: 1,
    paddingInline: 6,
  },
  worktrees: {
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    listStyle: 'none',
    margin: 0,
    padding: 0,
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
 * calls the one from `FastForwardProvider`, only after a confirmation. It shows the
 * remote URL as received: the main process strips credentials (ADR-0004
 * clause 7).
 */
export function RepoCard({ entry, now }: RepoCardProps) {
  const details = entry.status === 'loaded' ? entry.details : undefined;
  const state = details === undefined ? undefined : upstreamState(details);
  const edge = state === undefined ? null : upstreamEdgeStyle(state);

  return (
    <article
      data-testid="repo-card"
      data-upstream-state={state}
      {...stylex.props(styles.card, edge !== null && styles.edged, edge)}
    >
      <div {...stylex.props(styles.header)}>
        <span {...stylex.props(styles.title)}>
          <span data-testid="repo-name" {...stylex.props(styles.name)}>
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
        </span>
        <OpenActions path={entry.path} label={entry.name} />
      </div>
      <span data-testid="repo-path" {...stylex.props(mono)}>
        {entry.displayPath}
      </span>
      {entry.status === 'loading' && (
        <span role="status" aria-label="Loading details" {...stylex.props(styles.skeleton)} />
      )}
      {entry.status === 'error' && <span {...stylex.props(styles.error)}>{entry.error}</span>}
      {entry.status === 'loaded' && entry.details !== undefined && (
        <Details entry={entry} details={entry.details} now={now ?? new Date()} />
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

function Details({ entry, details, now }: { entry: RepoEntry; details: RepoDetails; now: Date }) {
  const { head, changes, upstream, lastCommit, remoteUrl, worktrees, projectTypes } = details;
  const clean = changes.staged === 0 && changes.modified === 0 && changes.untracked === 0;
  // Worktree paths reach the renderer in full. Reuse the home folder the main
  // process abbreviated in `displayPath`, so the renderer needs no `os` call.
  const homeDir = homeDirFromDisplayPath(entry.path, entry.displayPath);

  return (
    <>
      {projectTypes.length > 0 && (
        <div data-testid="type-badges" {...stylex.props(styles.row)}>
          {projectTypes.map((type) => (
            <span key={type} data-testid="type-badge" {...stylex.props(styles.badge, typeColorStyle(type))}>
              {PROJECT_TYPE_LABELS[type]}
            </span>
          ))}
        </div>
      )}

      <div {...stylex.props(styles.row)}>
        {head.kind === 'branch' ? (
          <TermLabel term="branch" testId="branch">
            {head.name}
          </TermLabel>
        ) : (
          <span data-testid="detached">
            <TermLabel term="detached">Detached</TermLabel>{' '}
            <span {...stylex.props(mono)}>{head.shortHash}</span>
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

      <div data-testid="upstream" {...stylex.props(styles.row)}>
        {upstream === null ? (
          <TermLabel term="noUpstream">No upstream</TermLabel>
        ) : (
          <>
            <TermLabel term="upstream">{upstream.name}</TermLabel>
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

      {details.fetchError !== undefined && (
        <span data-testid="fetch-error" {...stylex.props(styles.error)}>
          {details.fetchError}
        </span>
      )}

      <UpdateButton id={entry.id} name={entry.name} details={details} />

      <div data-testid="commit" {...stylex.props(styles.row)}>
        {lastCommit === null ? (
          <span {...stylex.props(muted)}>No commits yet</span>
        ) : (
          <>
            <span data-testid="commit-subject">{lastCommit.subject}</span>
            <span data-testid="commit-author" {...stylex.props(muted)}>
              {lastCommit.author}
            </span>
            <time
              data-testid="commit-date"
              dateTime={lastCommit.date}
              title={lastCommit.date}
              {...stylex.props(muted)}
            >
              {formatRelative(lastCommit.date, now)}
            </time>
          </>
        )}
      </div>

      <div data-testid="remote" {...stylex.props(styles.row)}>
        {remoteUrl === null ? (
          <TermLabel term="noRemote">No remote</TermLabel>
        ) : (
          <TermLabel term="remote">{remoteUrl}</TermLabel>
        )}
      </div>

      {worktrees.length > 0 && (
        <section aria-label="Worktrees" data-testid="worktrees">
          <ul {...stylex.props(styles.worktrees)}>
            {worktrees.map((worktree) => (
              <WorktreeRow key={worktree.path} worktree={worktree} homeDir={homeDir} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function WorktreeRow({ worktree, homeDir }: { worktree: WorktreeInfo; homeDir: string | null }) {
  const shownPath = homeDir === null ? worktree.path : abbreviateHome(worktree.path, homeDir);
  return (
    <li data-testid="worktree" {...stylex.props(styles.row)}>
      <span data-testid="worktree-info" {...stylex.props(styles.row)}>
        <span data-testid="worktree-path" {...stylex.props(mono)}>
          {shownPath}
        </span>
        {worktree.branch === null ? (
          <TermLabel term="detached">Detached</TermLabel>
        ) : (
          <TermLabel term="branch" testId="worktree-branch">
            {worktree.branch}
          </TermLabel>
        )}
        {worktree.prunable && <TermLabel term="prunable">prunable</TermLabel>}
        {worktree.missing && <TermLabel term="missing">missing</TermLabel>}
      </span>
      <OpenActions path={worktree.path} label={`worktree ${shownPath}`} />
    </li>
  );
}
