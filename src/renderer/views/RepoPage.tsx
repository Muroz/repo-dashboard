// One repo's own page, opened by realpath from the repo name on its card, a
// card's Jobs control or an action that names a `repo.page` (ADR-0064 clauses
// 6 and 8). It shows a `Repos › <name>` breadcrumb, then the page itself: a
// `PageHeader` titled with the repo's name (ADR-0071 clause 2), the `~` path,
// branch and upstream state, and a row of tabs: one per enabled plugin
// `repo.page` that applies to the repo, in plugin order, then Jobs. A page
// that declares `inputs` gets no tab: it opens only from a target.
//
// App passes the repo's entry from the scan store. Only the selected plugin
// tab calls `openPage`, once each time it is shown, and main checks the
// plugin path, page id and realpath again (ADR-0049 clause 14). With no plugin
// tab, nothing calls a plugin. A realpath the latest scan lacks shows a fixed
// message, and the page then draws no tab and calls no plugin. The Jobs tab
// lists only the records the jobs store already holds, and an `EmptyState`
// line when it lists none (ADR-0071 clause 8). Like a card, it reports
// a running job of an enabled plugin as on screen, so main polls that job
// (ADR-0057 clause 9); it asks main for nothing else (ADR-0064 clause 2).
//
// The name, path and branch come from the repo on disk, and page titles from
// plugins. All of them render as React text children or `title` text, never
// as markup (ADR-0020 clause 8, ADR-0049 clause 3).

import * as stylex from '@stylexjs/stylex';
import { useEffect, useId, useRef, type KeyboardEvent } from 'react';
import type { PluginJobsApi, PluginRunResult, PluginsApi, PluginStatus, RepoEntry } from '../../shared/types';
import { Breadcrumb } from '../components/Breadcrumb';
import { controlStyles } from '../components/controlStyles';
import { EmptyState } from '../components/patterns/EmptyState';
import { PageHeader } from '../components/patterns/PageHeader';
import type { RepoPageTab } from '../components/repoCard/repoPageNav';
import { UpstreamPill } from '../components/repoCard/UpstreamPill';
import { rowStyles } from '../components/rowLayout';
import { termLookStyle } from '../components/termLook';
import { JobListPage } from '../plugins/JobListPage';
import type { PluginActionHandlers } from '../plugins/PluginActionRow';
import { PluginErrorCard, type FailedPluginRunResult } from '../plugins/PluginErrorCard';
import { PluginRepoPage } from '../plugins/PluginRepoPage';
import { isPluginEnabled, JOB_EMPTY_MESSAGES } from '../selectors/jobList';
import {
  pageDeclaresInputs,
  scanViewKey,
  type HeldContribution,
  type IncomingCardResult,
  type PluginState,
} from '../store/pluginStore';

type PageResult = PluginRunResult<PluginStatus>;

/** Shown in place of the page when the latest scan has no repo at the realpath. */
export const REPO_NOT_SCANNED_MESSAGE = 'This repo is not in the last scan';

/** The `STALE` card for a requested page that is not one of the repo's tabs. The page never asks main for it. */
export const PAGE_NOT_ON_REPO: FailedPluginRunResult = {
  ok: false,
  kind: 'STALE',
  message: 'The plugin declares no such page for this repo.',
  stderr: '',
};

const mono = termLookStyle('mono');

const styles = stylex.create({
  // Holds the breadcrumb and, after it, the page root.
  frame: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-group)',
    minWidth: 0,
  },
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-5)',
    minWidth: 0,
  },
  state: {
    fontSize: 'var(--font-size-md)',
  },
  message: {
    color: 'var(--color-text-muted)',
    margin: 0,
  },
  tabs: {
    borderBottomColor: 'var(--color-border)',
    borderBottomStyle: 'solid',
    borderBottomWidth: 1,
    display: 'flex',
    flexWrap: 'wrap',
    gap: 'var(--space-2)',
    minWidth: 0,
  },
  tab: {
    borderBottomColor: 'var(--color-transparent)',
    borderBottomStyle: 'solid',
    borderBottomWidth: 2,
    color: 'var(--color-text-muted)',
    fontWeight: 'var(--font-weight-medium)',
    overflowWrap: 'anywhere',
    paddingBlock: 'var(--space-2)',
    paddingInline: 'var(--space-4)',
    textAlign: 'start',
  },
  tabSelected: {
    borderBottomColor: 'var(--color-accent)',
    color: 'var(--color-text)',
  },
});

/** One plugin tab: the plugin's stored path, the page id, and the label from the page's title or id. */
export interface PluginTab {
  pluginPath: string;
  pageId: string;
  label: string;
}

const isTab = (tab: Pick<PluginTab, 'pluginPath' | 'pageId'>, wanted: RepoPageTab | null): boolean =>
  wanted?.kind === 'plugin' && tab.pluginPath === wanted.pluginPath && tab.pageId === wanted.pageId;

/**
 * Whether the newest finished scan shows that main skipped `result`'s repo
 * for its view: the result is older than that scan, and the scan sent the
 * view to some repo. A scan sends a view to every repo whose names match its
 * `when` rule, so it would have sent one to this repo too.
 *
 * Only a full scan's own results count. An approval or finished-job result
 * covers one plugin or one repo and arrives after the scan whose id it
 * reuses has finished, so `scanFinished` never adds its view to
 * `finishedScanViews`. A scan still running changes nothing until it
 * finishes, because only `scanFinished` moves `finishedScanId`.
 */
export function skippedByFinishedScan(
  result: Pick<IncomingCardResult, 'scanId' | 'pluginPath' | 'viewId'>,
  finishedScanId: number | null,
  finishedScanViews: ReadonlySet<string>,
): boolean {
  return finishedScanId !== null && result.scanId < finishedScanId && finishedScanViews.has(scanViewKey(result));
}

/**
 * The enabled plugins' `repo.page` contributions that apply to `realpath`, in
 * plugin order. A page with no `when` rule applies to every repo. The renderer
 * holds no top-folder names, so it guesses a `when` rule's match:
 *
 * - A plugin that declares no `repo.card` gives no hint, so its page shows on
 *   every repo, and main's page-open check decides (ADR-0049 clause 14).
 * - Otherwise the page shows when the store holds one of the plugin's card
 *   results for the repo. Main runs a card view only for a repo whose names
 *   match its `when` rule (ADR-0049 clause 13). So a result from before the
 *   newest finished scan no longer counts when that scan sent the same view
 *   to another repo but not to this one (`skippedByFinishedScan`). A view
 *   that Refresh doesn't call (`statusOnRefresh: false`) keeps its older
 *   result.
 *
 * `keep`, the tab the page shows, stays in the list while its plugin is
 * enabled and declares the page, so a Refresh that has not yet sent the card
 * result again doesn't take the shown tab away.
 */
export function repoPageTabs(plugins: PluginState, realpath: string, keep: RepoPageTab | null = null): PluginTab[] {
  const tabs: PluginTab[] = [];
  for (const [pluginPath, contributions] of plugins.contributions) {
    if (!isPluginEnabled(plugins, pluginPath)) continue;
    const applies = pageAppliesTest(plugins, pluginPath, contributions, realpath);
    for (const c of contributions) {
      if (c.kind !== 'repo.page' || pageDeclaresInputs(c)) continue;
      if (applies(c) || isTab({ pluginPath, pageId: c.id }, keep)) tabs.push({ pluginPath, pageId: c.id, label: c.title ?? c.id });
    }
  }
  return tabs;
}

/** The `repoPageTabs` guess at whether one of the plugin's pages applies to `realpath`, without the shown-tab exception. */
function pageAppliesTest(
  plugins: PluginState,
  pluginPath: string,
  contributions: readonly HeldContribution[],
  realpath: string,
): (page: HeldContribution) => boolean {
  const hasCard = contributions.some((c) => c.kind === 'repo.card');
  const refreshViews = new Set(contributions.filter((c) => c.kind === 'repo.card' && c.statusOnRefresh !== false).map((c) => c.view));
  const hasCardResult = [...plugins.results.values()].some(
    (result) =>
      result.pluginPath === pluginPath &&
      result.repoRealpath === realpath &&
      !(refreshViews.has(result.viewId) && skippedByFinishedScan(result, plugins.finishedScanId, plugins.finishedScanViews)),
  );
  return (page) => page.when === undefined || !hasCard || hasCardResult;
}

const pluginTab = ({ pluginPath, pageId }: PluginTab): RepoPageTab => ({ kind: 'plugin', pluginPath, pageId });

/**
 * The page `wanted` names when it is a `repo.page` that declares `inputs` and
 * applies to `realpath`. Such a page has no tab, but a target that gives none
 * of its input still opens it here, and the plugin decides what to draw
 * (ADR-0066 clause 7). The caller has already turned a disabled plugin's
 * `wanted` into the first tab. Unlike a tab, the shown page gets no exception
 * from the `when` rule, or the rule would never hide it.
 */
function inputsPageWithoutTab(plugins: PluginState, realpath: string, wanted: RepoPageTab): PluginTab | undefined {
  if (wanted.kind !== 'plugin') return undefined;
  const contributions = plugins.contributions.get(wanted.pluginPath) ?? [];
  const page = contributions.find((c) => c.kind === 'repo.page' && c.id === wanted.pageId && pageDeclaresInputs(c));
  if (page === undefined || !pageAppliesTest(plugins, wanted.pluginPath, contributions, realpath)(page)) return undefined;
  return { pluginPath: wanted.pluginPath, pageId: page.id, label: page.title ?? page.id };
}

export interface RepoPageProps {
  realpath: string;
  /** The scan's entry at `realpath`, or `undefined` when the latest scan has none. */
  entry: RepoEntry | undefined;
  plugins: PluginState;
  /** The tab to show, or `null` for the first tab. */
  tab: RepoPageTab | null;
  onSelectTab(tab: RepoPageTab | null): void;
  /** Shows the Repos view, from the breadcrumb. */
  onOpenRepos(): void;
  /** `PluginsApi.openPage` with the repo's realpath, as a `repo.page` needs. */
  openPage(pluginPath: string, pageId: string, repoRealpath: string): Promise<PageResult>;
  /** What the action buttons and list rows of the page `pageId` from the plugin at `pluginPath` call. */
  actionHandlers(pluginPath: string, pageId: string): PluginActionHandlers;
  runAction: PluginJobsApi['runAction'];
  onOpenJob(pluginPath: string, jobId: string): void;
  /** Changes each time an action opens a page, so the tab mounts afresh even when it is the one shown. */
  visit: number;
  /** `PluginsApi.openLink`, for links in a plugin tab's document primitives. Without it, such a link opens nothing. */
  openLink?: PluginsApi['openLink'] | undefined;
}

export function RepoPage(props: RepoPageProps) {
  const { realpath, entry, onOpenRepos } = props;
  const name = entry?.name ?? realpath;
  return (
    <div {...stylex.props(styles.frame)}>
      <Breadcrumb parts={[{ label: 'Repos', onSelect: onOpenRepos }, { label: name }]} />
      <section aria-label={`Repo ${name}`} {...stylex.props(styles.root)}>
        <PageHeader title={name} />
        {entry === undefined ? (
          <p role="status" {...stylex.props(styles.message)}>
            {REPO_NOT_SCANNED_MESSAGE}
          </p>
        ) : (
          <ScannedRepo {...props} entry={entry} />
        )}
      </section>
    </div>
  );
}

function ScannedRepo({
  realpath,
  entry,
  plugins,
  tab,
  onSelectTab,
  openPage,
  actionHandlers,
  runAction,
  onOpenJob,
  visit,
  openLink,
}: RepoPageProps & { entry: RepoEntry }) {
  const baseId = useId();
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const details = entry.status === 'error' ? undefined : entry.details;
  // A plugin tab the user asked for whose plugin is no longer enabled falls
  // back to the first tab, and stays forgotten if the plugin comes back.
  const wantedGone = tab?.kind === 'plugin' && !isPluginEnabled(plugins, tab.pluginPath);
  const wanted = wantedGone ? null : tab;
  const pluginTabs = repoPageTabs(plugins, realpath, wanted);
  const selected: RepoPageTab = wanted ?? (pluginTabs[0] === undefined ? { kind: 'jobs' } : pluginTab(pluginTabs[0]));
  // With no tab asked for, or a gone one, App stores the tab shown as the one
  // asked for. A plugin or card result that arrives later then can't change it.
  useEffect(() => {
    if (wanted === null) onSelectTab(selected);
  });
  // -1 when the wanted page is not one of the repo's tabs.
  const selectedIndex = selected.kind === 'jobs' ? pluginTabs.length : pluginTabs.findIndex((t) => isTab(t, selected));
  const untabbed = selectedIndex === -1 ? inputsPageWithoutTab(plugins, realpath, selected) : undefined;

  const labels = [...pluginTabs.map((t) => t.label), 'Jobs'];
  const tabId = (index: number) => `${baseId}-tab-${index}`;
  const panelId = `${baseId}-panel`;
  const select = (index: number) => onSelectTab(index === pluginTabs.length ? { kind: 'jobs' } : pluginTab(pluginTabs[index]!));

  // Arrow keys, Home and End move focus between tabs; Enter or Space opens one,
  // so moving past a plugin tab never calls its plugin.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const count = labels.length;
    const current = tabRefs.current.findIndex((element) => element === document.activeElement);
    if (current === -1) return;
    const next = {
      ArrowRight: (current + 1) % count,
      ArrowLeft: (current - 1 + count) % count,
      Home: 0,
      End: count - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    tabRefs.current[next]?.focus();
  };

  let panel;
  if (selected.kind === 'jobs') {
    panel = (
      <JobListPage
        scope={{ repo: realpath }}
        repoName={entry.name}
        plugins={plugins}
        runAction={runAction}
        onOpenJob={onOpenJob}
        empty={<EmptyState message={JOB_EMPTY_MESSAGES.repo} />}
      />
    );
  } else if (selectedIndex === -1 && untabbed === undefined) {
    panel = <PluginErrorCard result={PAGE_NOT_ON_REPO} />;
  } else {
    const shown = untabbed ?? pluginTabs[selectedIndex]!;
    panel = (
      <PluginRepoPage
        // A new key for another page or visit, so its call and result start fresh.
        key={`${shown.pluginPath}\0${shown.pageId}\0${visit}`}
        openPage={openPage}
        pluginPath={shown.pluginPath}
        pageId={shown.pageId}
        repoRealpath={realpath}
        title={shown.label}
        repoName={entry.name}
        actionHandlers={actionHandlers(shown.pluginPath, shown.pageId)}
        openLink={openLink}
      />
    );
  }

  return (
    <>
      <div {...stylex.props(rowStyles.stack)}>
        <div {...stylex.props(rowStyles.row)}>
          <span data-testid="repo-page-path" title={entry.displayPath} {...stylex.props(mono, rowStyles.truncate)}>
            {entry.displayPath}
          </span>
        </div>
        {details !== undefined && (
          <div data-testid="repo-page-state" {...stylex.props(rowStyles.row, styles.state)}>
            {details.head.kind === 'branch' ? (
              <span data-testid="repo-page-branch" title={details.head.name} {...stylex.props(mono, rowStyles.truncate)}>
                {details.head.name}
              </span>
            ) : (
              <span data-testid="repo-page-branch" {...stylex.props(mono, rowStyles.fixed)}>
                {`Detached ${details.head.shortHash}`}
              </span>
            )}
            <UpstreamPill details={details} />
          </div>
        )}
      </div>
      <div role="tablist" aria-label="Repo pages" onKeyDown={onKeyDown} {...stylex.props(styles.tabs)}>
        {labels.map((label, index) => {
          const isSelected = index === selectedIndex;
          return (
            <button
              // Tabs keep their place while shown, so the index is a stable key.
              key={index}
              ref={(element) => {
                tabRefs.current[index] = element;
              }}
              type="button"
              role="tab"
              id={tabId(index)}
              aria-selected={isSelected}
              aria-controls={isSelected ? panelId : undefined}
              // With no tab selected, the first one takes focus from Tab.
              tabIndex={isSelected || (selectedIndex === -1 && index === 0) ? 0 : -1}
              onClick={() => select(index)}
              {...stylex.props(controlStyles.quiet, controlStyles.focusRing, styles.tab, isSelected && styles.tabSelected)}
            >
              {label}
            </button>
          );
        })}
      </div>
      <div
        role="tabpanel"
        id={panelId}
        {...(selected.kind === 'plugin' && selectedIndex === -1
          ? { 'aria-label': untabbed?.label ?? selected.pageId }
          : { 'aria-labelledby': tabId(selectedIndex) })}
      >
        {panel}
      </div>
    </>
  );
}
