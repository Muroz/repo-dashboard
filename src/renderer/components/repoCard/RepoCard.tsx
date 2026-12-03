import * as stylex from '@stylexjs/stylex';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import {
  PROJECT_TYPE_LABELS,
  type RepoDetails as RepoDetailsData,
  type RepoEntry,
  type RepoPageApi,
} from '../../../shared/types';
import { upstreamEdgeStyle, upstreamPillStyle, upstreamTone } from '../../repo/upstreamColors';
import { upstreamLabel, upstreamState } from '../../repo/upstreamState';
import { UNGROUPED_ID } from '../../selectors/repoList';
import { typeColorStyle } from '../../theme/projectTypeColors';
import { badgeStyles } from '../badgeStyles';
import { controlStyles } from '../controlStyles';
import { EntryNote } from '../EntryNote';
import { useRepoGroups } from '../GroupsProvider';
import { OpenActions } from '../OpenActions';
import { RepoDetails } from '../RepoDetails';
import { GIT_DETAILS_ROWS, rowStyles } from '../rowLayout';
import { ErrorRows } from '../skeletons/ErrorRows';
import { GitDetailsSkeleton } from '../skeletons/GitDetailsSkeleton';
import { TermLabel } from '../TermLabel';
import { WorktreeSection } from '../WorktreeSection';
import { termLookStyle } from '../termLook';
import { homeDirFromDisplayPath } from './format';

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
  // A basis of 0 makes a long name give way to the buttons and their error
  // line. The minimum keeps part of the name next to a long error.
  title: {
    flexBasis: 0,
    flexGrow: 1,
    minWidth: 'calc(var(--space-8) * 3)',
    overflow: 'hidden',
  },
  pathRow: {
    justifyContent: 'space-between',
  },
  groupLabel: {
    alignItems: 'center',
    color: 'var(--color-text-muted)',
    display: 'inline-flex',
    flexShrink: 0,
    fontSize: 'var(--font-size-sm)',
    gap: 'var(--space-3)',
  },
  // A fixed box, so neither the groups loading nor a long name moves the card.
  groupSelect: {
    fontSize: 'var(--font-size-sm)',
    height: 'var(--row-height-sm)',
    opacity: {
      default: null,
      ':disabled': 0.6,
    },
    paddingBlock: 0,
    width: 'calc(var(--space-8) * 5)',
  },
  name: {
    fontSize: 'var(--font-size-lg)',
    fontWeight: 'var(--font-weight-semibold)',
  },
  text: {
    fontSize: 'var(--font-size-md)',
  },
});

// The default lets a card render without a provider; its link then reports STALE.
const RepoPageContext = createContext<RepoPageApi>({
  openRepoWebPage: async () => ({ ok: false, error: 'STALE' }),
});

/** Gives every `RepoCard` below it the bridge call that opens a web page. `App` passes the preload API. */
export const RepoPageProvider = RepoPageContext.Provider;

const STALE_LINK_MESSAGE = 'This link is out of date. Refresh to update it.';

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
 * `FastForwardProvider`, only after a confirmation. Its web page link calls the
 * one from `RepoPageProvider`, only when clicked. Its Group select moves the
 * repo through `GroupsProvider`. A worktree row reads its details through
 * `WorktreeRowsProvider`, only when expanded. The card shows the remote URL as
 * received: the main process strips credentials (ADR-0004 clause 7).
 *
 * Every row has a fixed height, so the card keeps its height from the first
 * render: the git details take the rows `GitDetailsSkeleton` reserved, and
 * only the user's expand or collapse changes the height. Commit lists and the
 * note editor open inline through `Disclosure` (ADR-0019 clauses 5 and 6).
 */
export function RepoCard({ entry, now }: RepoCardProps) {
  const { errors, clearError } = useRepoGroups();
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
              {...stylex.props(badgeStyles.badge, upstreamPillStyle(state))}
            >
              {upstreamLabel(state, details)}
            </span>
          )}
          {details !== undefined && details.projectTypes.length > 0 && (
            <span data-testid="type-badges" {...stylex.props(rowStyles.shrink, styles.text)}>
              {details.projectTypes.map((type) => (
                <span key={type} data-testid="type-badge" {...stylex.props(badgeStyles.badge, typeColorStyle(type))}>
                  {PROJECT_TYPE_LABELS[type]}
                </span>
              ))}
            </span>
          )}
        </span>
        <OpenActions
          target={entry.path}
          label={entry.name}
          size="md"
          error={errors.get(entry.id)}
          onClearError={() => clearError(entry.id)}
        />
      </div>
      <div {...stylex.props(rowStyles.row, styles.pathRow)}>
        <span data-testid="repo-path" title={entry.displayPath} {...stylex.props(mono, rowStyles.truncate)}>
          {entry.displayPath}
        </span>
        <GroupSelect realpath={entry.id} />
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
 * Always shows the stored group, so a refused move puts the old choice back.
 * The user writes group names, so render them as plain text, never as HTML (ADR-0040 clause 10).
 */
function GroupSelect({ realpath }: { realpath: string }) {
  const { groups, groupIds, move } = useRepoGroups();
  const value = groupIds.get(realpath) ?? UNGROUPED_ID;
  return (
    <label {...stylex.props(styles.groupLabel)}>
      <span>Group</span>
      <select
        value={value}
        title={groups.find((group) => group.id === value)?.name}
        disabled={groups.length === 0}
        onChange={(event) => move(realpath, event.target.value === UNGROUPED_ID ? null : event.target.value)}
        {...stylex.props(controlStyles.field, controlStyles.focusRing, rowStyles.truncate, styles.groupSelect)}
      >
        <option value={UNGROUPED_ID}>Ungrouped</option>
        {groups.map((group) => (
          <option key={group.id} value={group.id}>
            {group.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * Opens the repo's web page. It sends main only the realpath, and main builds
 * the URL itself (ADR-0042 clause 6). New details clear the error.
 */
function useOpenWebPage(realpath: string, details: RepoDetailsData) {
  const api = useContext(RepoPageContext);
  const [error, setError] = useState<string | null>(null);
  const latestRequest = useRef(0);
  useEffect(() => {
    // A reply to a click made before these details must not show.
    latestRequest.current += 1;
    setError(null);
  }, [details]);

  const open = () => {
    const request = ++latestRequest.current;
    const fail = () => {
      if (request === latestRequest.current) setError(STALE_LINK_MESSAGE);
    };
    setError(null);
    api.openRepoWebPage(realpath).then((result) => {
      if (!result.ok) fail();
    }, fail);
  };
  return { error, open };
}

/**
 * The card's git details in `GIT_DETAILS_ROWS` fixed rows: `RepoDetails`
 * (branch and counts, upstream with the Update button, last commit), remote,
 * and the worktree heading or an empty row. Only an open commit list or
 * worktree section adds height.
 */
export function Details({ entry, details, now }: { entry: RepoEntry; details: RepoDetailsData; now: Date }) {
  const { remoteUrl, webPageUrl, worktrees } = details;
  const webPage = useOpenWebPage(entry.id, details);
  // Worktree paths reach the renderer in full. Reuse the home folder the main
  // process abbreviated in `displayPath`, so the renderer needs no `os` call.
  const home = homeDirFromDisplayPath(entry.path, entry.displayPath) ?? '';

  return (
    <div data-testid="git-details" {...stylex.props(rowStyles.stack)}>
      <RepoDetails
        details={details}
        path={entry.path}
        now={now}
        showUpdate
        update={{ id: entry.id, name: entry.name, details }}
        webPageError={webPage.error}
      />

      <div {...stylex.props(rowStyles.row, styles.text)}>
        <div data-testid="remote" {...stylex.props(rowStyles.shrink)}>
          {remoteUrl === null ? (
            <TermLabel term="noRemote">No remote</TermLabel>
          ) : (
            <TermLabel term="remote" truncateTitle={remoteUrl}>
              {remoteUrl}
            </TermLabel>
          )}
          {/* The URL comes from the repo, so it is only ever title text (ADR-0042 clause 7). */}
          {webPageUrl !== null && (
            <button
              type="button"
              data-testid="web-page-link"
              title={webPageUrl}
              onClick={webPage.open}
              {...stylex.props(controlStyles.quiet, controlStyles.link, controlStyles.focusRing, rowStyles.fixed)}
            >
              Open web page
            </button>
          )}
        </div>
      </div>

      {worktrees.length > 0 ? (
        <WorktreeSection entry={entry} worktrees={worktrees} home={home} now={now} />
      ) : (
        <div aria-hidden="true" {...stylex.props(rowStyles.row)} />
      )}
    </div>
  );
}
