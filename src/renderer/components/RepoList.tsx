import * as stylex from '@stylexjs/stylex';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  MAX_GROUP_NAME_LENGTH,
  MAX_GROUPS,
  type GroupChangeResult,
  type GroupList,
  type GroupResult,
  type ListPrefs,
  type MoveGroupResult,
  type RepoEntry,
  UNGROUPED_FOLD_KEY,
} from '../../shared/types';
import { selectListView } from '../selectors/listView';
import { selectSections, type RepoSection } from '../selectors/repoList';
import { controlStyles } from './controlStyles';
import { Disclosure } from './Disclosure';
import type { FolderError, FolderErrorGroup, RootError } from '../store/scanStore';
import { FolderErrorList } from './FolderErrors';
import { GroupSectionMenu } from './GroupSectionMenu';
import { ChevronDownIcon } from './icons';
import { ListToolbar } from './ListToolbar';
import { Button } from './patterns/Button';
import { RepoListEmptyState, type RepoListEmptyStateProps } from './RepoListEmptyState';
import { RepoCard } from './repoCard/RepoCard';
import { SelectionBar } from './SelectionBar';
import { useRepoGroups } from './GroupsProvider';
import { SkeletonRows } from './skeletons/SkeletonRows';
import { TypeFilter } from './TypeFilter';

const NO_COMMIT_TIMES: ReadonlyMap<string, number> = new Map();
const NO_GROUPS: GroupList['groups'] = [];
const NO_MEMBERS: GroupList['members'] = [];
const NO_FOLDS: readonly string[] = [];
const FINDING_ROWS = 3;

const styles = stylex.create({
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-item)',
    listStyle: 'none',
    margin: 0,
    padding: 0,
  },
  entry: {
    backgroundColor: 'var(--color-surface-raised)',
    borderColor: 'var(--color-border)',
    borderRadius: 'var(--radius-lg)',
    borderStyle: 'solid',
    borderWidth: 1,
    boxShadow: 'var(--shadow-sm)',
    padding: 'var(--space-group)',
  },
  // A notice above the list: the scan error and each root that cannot be read.
  error: {
    backgroundColor: 'var(--color-status-error-bg)',
    borderRadius: 'var(--radius-md)',
    color: 'var(--color-status-error-fg)',
    fontSize: 'var(--font-size-md)',
    margin: 0,
    paddingBlock: 'var(--space-item)',
    paddingInline: 'var(--space-group)',
  },
  scanError: {
    marginBottom: 'var(--space-group)',
  },
  rootErrors: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-item)',
    marginBottom: 'var(--space-group)',
  },
  sections: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-panel)',
    listStyle: 'none',
    margin: 0,
    padding: 0,
  },
  sectionHeader: {
    alignItems: 'center',
    backgroundColor: {
      default: 'var(--color-transparent)',
      ':hover': 'var(--color-surface-hover)',
    },
    borderColor: 'var(--color-transparent)',
    borderRadius: 'var(--radius-md)',
    borderStyle: 'solid',
    borderWidth: 1,
    color: 'var(--color-text)',
    display: 'flex',
    fontFamily: 'inherit',
    fontSize: 'var(--font-size-lg)',
    fontWeight: 'var(--font-weight-semibold)',
    flexGrow: 1,
    gap: 'var(--space-item)',
    lineHeight: 'var(--line-height-tight)',
    minWidth: 0,
    overflow: 'hidden',
    paddingBlock: 'var(--space-item)',
    paddingInline: 'var(--space-item)',
    textAlign: 'start',
  },
  sectionTitle: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  sectionHeaderBlock: {
    marginBottom: 'var(--space-item)',
  },
  // The header button, or the rename field, then the group menu. The fixed
  // height keeps the row the same whether the section is open or folded, and
  // whether or not the row has a menu (ADR-0019 clause 5).
  sectionHeaderRow: {
    alignItems: 'center',
    display: 'flex',
    gap: 'var(--space-item)',
    height: 'var(--row-height-md)',
  },
  renameField: {
    flexGrow: 1,
    minWidth: 0,
  },
  headerError: {
    color: 'var(--color-status-error-fg)',
    fontSize: 'var(--font-size-md)',
    margin: 0,
    paddingInline: 'var(--space-item)',
  },
  noRepos: {
    color: 'var(--color-text-muted)',
    margin: 0,
    paddingInline: 'var(--space-item)',
  },
  // One line whatever the count, so its height never depends on the text (ADR-0019 clause 2).
  waiting: {
    alignItems: 'center',
    backgroundColor: 'var(--color-status-warning-bg)',
    borderRadius: 'var(--radius-md)',
    color: 'var(--color-status-warning-fg)',
    display: 'flex',
    fontSize: 'var(--font-size-md)',
    gap: 'var(--space-item)',
    lineHeight: 'var(--line-height-tight)',
    marginBottom: 'var(--space-group)',
    paddingBlock: 'var(--space-item)',
    paddingInline: 'var(--space-group)',
  },
  waitingText: {
    flexGrow: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  waitingButton: {
    flexShrink: 0,
  },
});

/**
 * The section header's fold arrow: it points down while the section is open
 * and turns to point right while it is folded. The glyph takes its size from
 * `--size-icon-glyph` in `ChevronDownIcon`.
 */
export const foldArrowStyles = stylex.create({
  arrow: {
    color: 'var(--color-text-muted)',
    display: 'flex',
    flexShrink: 0,
    transitionDuration: 'var(--motion-duration-fast)',
    transitionProperty: 'transform',
    transitionTimingFunction: 'var(--motion-easing-standard)',
  },
  folded: {
    transform: 'rotate(-90deg)',
  },
});

/** The waiting line's text, singular for one job. */
export function waitingLineText(count: number): string {
  return count === 1 ? '1 job is waiting for your answer' : `${count} jobs are waiting for your answer`;
}

function WaitingLine({ count, onOpenJobs }: { count: number; onOpenJobs(): void }) {
  if (count <= 0) return null;
  const text = waitingLineText(count);
  return (
    <div data-testid="jobs-waiting-line" {...stylex.props(styles.waiting)}>
      <span title={text} {...stylex.props(styles.waitingText)}>
        {text}
      </span>
      <Button variant="secondary" onClick={onOpenJobs} className={stylex.props(styles.waitingButton).className}>
        Open Jobs
      </Button>
    </div>
  );
}

/** Select mode's checked repos, by realpath. Components take `null` while select mode is off. */
interface Selection {
  checked: ReadonlySet<string>;
  setChecked(realpath: string, checked: boolean): void;
}

function Cards({
  entries,
  label,
  selection,
}: {
  entries: readonly RepoEntry[];
  label: string;
  selection: Selection | null;
}) {
  return (
    <ul aria-label={label} {...stylex.props(styles.list)}>
      {entries.map((entry) => (
        <li key={entry.id} data-testid="repo-entry" {...stylex.props(styles.entry)}>
          <RepoCard
            entry={entry}
            selectable={selection !== null}
            checked={selection?.checked.has(entry.id) ?? false}
            onCheckedChange={(checked) => selection?.setChecked(entry.id, checked)}
          />
        </li>
      ))}
    </ul>
  );
}

const HEADER_FAILED = 'Could not change the group. Try again.';

type HeaderResult = GroupResult | GroupChangeResult | MoveGroupResult;

const HEADER_MESSAGES: Record<Extract<HeaderResult, { ok: false }>['error'], string> = {
  'invalid-name': `Enter a name of 1 to ${MAX_GROUP_NAME_LENGTH} characters.`,
  'duplicate-name': 'A group with that name already exists.',
  limit: `You can have at most ${MAX_GROUPS} groups.`,
  'unknown-group': 'That group no longer exists.',
  // The menu moves no repos and offers no move past either end, so these mean a bug.
  'unknown-repo': HEADER_FAILED,
  'at-edge': HEADER_FAILED,
  'invalid-direction': HEADER_FAILED,
};

/**
 * One group's header and, inline below it, its cards. The header text, the
 * rename field's value and the error are React text, so React escapes the
 * user's group name (ADR-0040 clause 10). A stored group's header also has the
 * group menu; Ungrouped's has none (ADR-0065 clause 2). The section is open
 * exactly when `section.folded` is false.
 */
function GroupSection({
  section,
  onToggle,
  selection,
}: {
  section: RepoSection;
  onToggle(open: boolean): void;
  selection: Selection | null;
}) {
  const { renameGroup, moveGroup, deleteGroup, reload } = useRepoGroups();
  // The rename field's text while the header shows the field, otherwise `null`.
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A second Enter or menu choice while a call is out would reach main after
  // the first and could report an error for a change that worked.
  const busy = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  const editing = draft !== null;
  useEffect(() => {
    if (!editing) return;
    field.current?.focus();
    field.current?.select();
  }, [editing]);

  /** Runs one change at a time. Resolves to `null` if another change is out or the call throws. */
  const run = async (change: () => Promise<HeaderResult>): Promise<HeaderResult | null> => {
    if (busy.current) return null;
    busy.current = true;
    setError(null);
    try {
      const result = await change();
      if (!result.ok) {
        setError(HEADER_MESSAGES[result.error]);
        // Another change deleted the group, so the shown list is out of date (ADR-0040 clause 7).
        if (result.error === 'unknown-group') await reload();
      }
      return result;
    } catch (thrown) {
      console.error('Could not change the repo group', thrown);
      setError(HEADER_FAILED);
      return null;
    } finally {
      busy.current = false;
    }
  };

  const submitRename = async (name: string) => {
    const result = await run(() => renameGroup(section.id, name));
    // Any other refusal, such as a name error, keeps the field open to fix.
    if (result !== null && (result.ok || result.error === 'unknown-group')) setDraft(null);
  };
  const cancelRename = () => {
    setDraft(null);
    setError(null);
  };

  const label = `${section.name} (${section.entries.length})`;
  const header = (trigger: ReactNode) => (
    <div {...stylex.props(styles.sectionHeaderBlock)}>
      <div {...stylex.props(styles.sectionHeaderRow)}>
        {editing ? (
          <input
            ref={field}
            type="text"
            aria-label={`New name for ${section.name}`}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              // While an input method composes text, Enter and Escape confirm or
              // drop the composition and must not submit or cancel the rename.
              // Some browsers report that key as keyCode 229 with no isComposing.
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === 'Enter') {
                event.preventDefault();
                void submitRename(draft);
              } else if (event.key === 'Escape') {
                event.preventDefault();
                cancelRename();
              }
            }}
            {...stylex.props(controlStyles.field, controlStyles.focusRing, styles.renameField)}
          />
        ) : (
          trigger
        )}
        {section.hasMenu && (
          <GroupSectionMenu
            groupName={section.name}
            isFirst={!section.canMoveUp}
            isLast={!section.canMoveDown}
            onRename={() => {
              // Already editing: keep the user's draft and only bring the field back into focus.
              if (editing) {
                field.current?.focus();
                field.current?.select();
                return;
              }
              setError(null);
              setDraft(section.name);
            }}
            onMove={(direction) => void run(() => moveGroup(section.id, direction))}
            onDelete={() => void run(() => deleteGroup(section.id))}
          />
        )}
      </div>
      {error !== null && (
        <p role="alert" {...stylex.props(styles.headerError)}>
          {error}
        </p>
      )}
    </div>
  );
  return (
    <li data-testid="repo-section" data-section-id={section.id}>
      <Disclosure
        label={
          <>
            <span data-testid="fold-arrow" {...stylex.props(foldArrowStyles.arrow, section.folded && foldArrowStyles.folded)}>
              <ChevronDownIcon />
            </span>
            <span {...stylex.props(styles.sectionTitle)}>{label}</span>
          </>
        }
        title={label}
        open={!section.folded}
        onToggle={onToggle}
        triggerStyle={styles.sectionHeader}
        renderTrigger={header}
      >
        {section.entries.length === 0 ? (
          <p {...stylex.props(styles.noRepos)}>No repos</p>
        ) : (
          <Cards entries={section.entries} label={section.name} selection={selection} />
        )}
      </Disclosure>
    </li>
  );
}

export interface RepoListProps {
  entries: readonly RepoEntry[];
  rootErrors: readonly RootError[];
  folderErrors: ReadonlyMap<FolderErrorGroup, readonly FolderError[]>;
  /** Roots of the last finished scan; `null` until one finishes. */
  finishedRoots: readonly string[] | null;
  /** The message of a failure that stopped every git job, such as a missing git. */
  scanError?: string | null;
  /** Last commit times as of the last finished scan; see `ScanState.commitTimes`. */
  commitTimes?: ReadonlyMap<string, number>;
  /** The type filter's source; see `ScanState.lastFinishedScanRepos`. */
  lastFinishedScanRepos: readonly RepoEntry[];
  /**
   * Every entry the store holds, listed or not; defaults to `entries`. The
   * empty states read this, so repos found before a first list shows keep
   * the add-root and no-repos prompts away.
   */
  foundEntries?: readonly RepoEntry[];
  /** True while no entry may show yet: a first scan is finding repos, or a setting the cards need is loading. */
  finding?: boolean;
  /** The repo groups, in the order their sections show. With none, the list has no section headers. */
  groups?: GroupList['groups'];
  members?: GroupList['members'];
  /** False until the first group load settles. The list waits for it, so sections are there on first paint. */
  groupsLoaded?: boolean;
  /**
   * True while a scan or Refresh runs. Group changes that arrive then wait
   * for it to end, so no shown entry moves without a toggle (ADR-0022).
   */
  scanning?: boolean;
  prefs: ListPrefs;
  onPrefsChange(patch: Partial<ListPrefs>): void;
  /**
   * The folded section keys, from `useListPrefs`. `null` while the stored
   * keys load; the list shows skeleton rows until then, so a stored fold
   * never closes a section that has already shown open.
   */
  foldedSections: readonly string[] | null;
  /** Called once per header click with the new keys. */
  onFoldedSectionsChange(keys: readonly string[]): void;
  onAddRoot: RepoListEmptyStateProps['onAddRoot'];
  onOpenSettings(): void;
  /**
   * The jobs waiting for the user's answer, from `selectWaitingCount`, the
   * same number the Jobs nav count shows (ADR-0064 clause 4). Above 0 the list
   * shows a waiting line with an Open Jobs button; at 0 it shows none.
   */
  waitingCount?: number;
  onOpenJobs?(): void;
}

export function RepoList({
  entries,
  rootErrors,
  folderErrors,
  finishedRoots,
  scanError = null,
  commitTimes = NO_COMMIT_TIMES,
  lastFinishedScanRepos,
  foundEntries = entries,
  finding = false,
  groups: latestGroups = NO_GROUPS,
  members: latestMembers = NO_MEMBERS,
  groupsLoaded = true,
  scanning = false,
  prefs,
  onPrefsChange,
  foldedSections,
  onFoldedSectionsChange,
  onAddRoot,
  onOpenSettings,
  waitingCount = 0,
  onOpenJobs = () => {},
}: RepoListProps) {
  const waitingLine = <WaitingLine count={waitingCount} onOpenJobs={onOpenJobs} />;
  const scanErrorAlert = scanError !== null && (
    <p role="alert" {...stylex.props(styles.error, styles.scanError)}>
      {scanError}
    </p>
  );
  // The groups the sections use. The first load applies even mid-scan, since
  // the list shows skeleton rows until then; later changes wait for the scan to end.
  const [held, setHeld] = useState({ groups: latestGroups, members: latestMembers, loaded: groupsLoaded });
  if (
    (!scanning || !held.loaded) &&
    (held.groups !== latestGroups || held.members !== latestMembers || held.loaded !== groupsLoaded)
  ) {
    setHeld({ groups: latestGroups, members: latestMembers, loaded: groupsLoaded });
  }
  const { groups, members } = held;

  // Search text is never saved, unlike the sort and filter, so it starts empty on every load.
  const [query, setQuery] = useState('');
  const sections = useMemo(
    () =>
      selectSections(
        entries,
        { query, dirtyOnly: prefs.filter === 'changes', typeFilter: prefs.typeFilter, sort: prefs.sort },
        groups,
        members,
        commitTimes,
        foldedSections ?? NO_FOLDS,
      ),
    [entries, query, prefs.filter, prefs.typeFilter, prefs.sort, groups, members, commitTimes, foldedSections],
  );
  const shown = sections.reduce((sum, section) => sum + section.entries.length, 0);

  // A section's id is its fold key: the group id, or `UNGROUPED_FOLD_KEY` for
  // Ungrouped. Until the next fold write, a deleted group's key stays, so a
  // group that Undo brings back shows folded as before. The write drops keys
  // of groups gone from both the shown and the latest list: any fold write
  // makes the pending Undo `STALE` (ADR-0065 clause 8), so no Undo can bring
  // those groups back.
  const setOpen = (id: string, open: boolean) => {
    const live = new Set([UNGROUPED_FOLD_KEY, ...groups.map((g) => g.id), ...latestGroups.map((g) => g.id)]);
    const others = (foldedSections ?? NO_FOLDS).filter((key) => key !== id && live.has(key));
    onFoldedSectionsChange(open ? others : [...others, id]);
  };

  const { openMoveDialog } = useRepoGroups();
  const [selectMode, setSelectMode] = useState(false);
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    // Prune against every listed entry, not the sections, so a repo the search
    // or a filter hides stays checked and counted.
    const live = new Set(entries.map((entry) => entry.id));
    setChecked((current) =>
      [...current].every((id) => live.has(id)) ? current : new Set([...current].filter((id) => live.has(id))),
    );
  }, [entries]);
  const stopSelect = () => {
    setSelectMode(false);
    setChecked(new Set());
  };
  const selection: Selection | null = selectMode
    ? {
        checked,
        setChecked: (realpath, on) =>
          setChecked((current) => {
            const next = new Set(current);
            if (on) next.add(realpath);
            else next.delete(realpath);
            return next;
          }),
      }
    : null;
  const moveChecked = () =>
    openMoveDialog(
      entries.filter((entry) => checked.has(entry.id)).map((entry) => ({ realpath: entry.id })),
      stopSelect,
    );

  const view = selectListView({ entries: foundEntries, rootErrors, finishedRoots });
  if (view !== 'list') {
    // The add-root prompt replaces the missing-root errors, so no root error
    // shows. Folder errors still show: they explain why a root looks empty.
    return (
      <>
        {waitingLine}
        {scanErrorAlert}
        <FolderErrorList folderErrors={folderErrors} />
        <RepoListEmptyState
          kind={view}
          roots={finishedRoots ?? []}
          onAddRoot={onAddRoot}
          onOpenSettings={onOpenSettings}
        />
      </>
    );
  }

  return (
    <section>
      {waitingLine}
      {scanErrorAlert}
      {rootErrors.length > 0 && (
        <div {...stylex.props(styles.rootErrors)}>
          {rootErrors.map((rootError) => (
            <p key={rootError.path} role="alert" {...stylex.props(styles.error)}>
              Cannot scan {rootError.path}: {rootError.message} ({rootError.code})
            </p>
          ))}
        </div>
      )}
      <FolderErrorList folderErrors={folderErrors} />
      <ListToolbar
        query={query}
        onQueryChange={setQuery}
        prefs={prefs}
        onPrefsChange={onPrefsChange}
        shown={shown}
        total={entries.length}
        selectMode={selectMode}
        onToggleSelect={() => (selectMode ? stopSelect() : setSelectMode(true))}
      />
      <TypeFilter
        lastFinishedScanRepos={lastFinishedScanRepos}
        selected={prefs.typeFilter}
        onChange={(typeFilter) => onPrefsChange({ typeFilter })}
      />
      {finding || !held.loaded || foldedSections === null ? (
        <SkeletonRows rows={FINDING_ROWS} label="Finding repositories" />
      ) : !sections[0]!.header ? (
        <Cards entries={sections[0]!.entries} label="Repositories" selection={selection} />
      ) : (
        <ul aria-label="Repositories" {...stylex.props(styles.sections)}>
          {sections.map((section) => (
            <GroupSection
              key={section.id}
              section={section}
              onToggle={(open) => setOpen(section.id, open)}
              selection={selection}
            />
          ))}
        </ul>
      )}
      {selectMode && <SelectionBar count={checked.size} onMove={moveChecked} onCancel={stopSelect} />}
    </section>
  );
}
