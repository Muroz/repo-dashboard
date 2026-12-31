import * as stylex from '@stylexjs/stylex';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { PageInput } from '../shared/pluginViews';
import type { PluginRunResult, PluginStatus, RepoDashboardApi, RepoDetails, RunActionRequest } from '../shared/types';
import type { BreadcrumbPart } from './components/Breadcrumb';
import { CommitsProvider } from './components/CommitListDisclosure';
import { controlStyles } from './components/controlStyles';
import { NotesProvider } from './components/EntryNote';
import { FetchHelpProvider } from './components/FetchHelpDialog';
import { GroupsProvider } from './components/GroupsProvider';
import { IconButton } from './components/IconButton';
import { GearIcon } from './components/icons';
import { LegendDialog } from './components/LegendDialog';
import { OpenersProvider } from './components/OpenActions';
import { RefreshButton } from './components/RefreshButton';
import { HostCountsProvider, RepoPageProvider } from './components/repoCard/RepoCard';
import { RepoPageNavProvider, type OpenRepoPage, type RepoPageTab } from './components/repoCard/repoPageNav';
import { RepoList } from './components/RepoList';
import { UndoMessage } from './components/UndoMessage';
import { FastForwardProvider } from './components/UpdateButton';
import { WorktreeRowsProvider } from './components/WorktreeSection';
import { useBackNavigation } from './hooks/useBackNavigation';
import { useGroups } from './hooks/useGroups';
import { useListPrefs } from './hooks/useListPrefs';
import { useNotes } from './hooks/useNotes';
import { NoteLinksProvider } from './notes/NoteLinks';
import { JobThreadPage, type JobPageOrigin } from './plugins/JobThreadPage';
import type { PluginActionHandlers } from './plugins/PluginActionRow';
import { PluginCardProvider } from './plugins/PluginCardSlot';
import { PluginInputPage } from './plugins/PluginInputPage';
import { PAGE_UNREACHABLE_MESSAGE, PluginNavPage } from './plugins/PluginNavPage';
import { isPluginEnabled, selectWaitingCount } from './selectors/jobList';
import { createJobsStore, JobsStoreProvider, type JobsStore } from './store/jobsStore';
import {
  createPluginStore,
  navEntries,
  navPages,
  type HeldContribution,
  type NavPage,
  type PluginState,
  type PluginStore,
} from './store/pluginStore';
import { createScanStore, selectListedEntries, type ScanStore } from './store/scanStore';
import { createWorktreeRowsStore, worktreeListsFromScan } from './store/worktreeRowsStore';
import { JobsView } from './views/JobsView';
import { OrphanedNotesView } from './views/OrphanedNotes';
import { RepoPage } from './views/RepoPage';
import { SettingsView } from './views/Settings';

const styles = stylex.create({
  main: {
    color: 'var(--color-text)',
    fontFamily: 'var(--font-family-sans)',
    fontSize: 'var(--font-size-md)',
    lineHeight: 'var(--line-height-normal)',
    marginInline: 'auto',
    maxWidth: 960,
    padding: 'var(--space-7)',
  },
  header: {
    alignItems: 'center',
    display: 'flex',
    flexWrap: 'wrap',
    gap: 'var(--space-5)',
    justifyContent: 'space-between',
    marginBottom: 'var(--space-6)',
  },
  title: {
    fontSize: 'var(--font-size-xl)',
    fontWeight: 'var(--font-weight-semibold)',
    lineHeight: 'var(--line-height-tight)',
    margin: 0,
  },
  nav: {
    alignItems: 'center',
    display: 'flex',
    gap: 'var(--space-2)',
    marginInlineStart: 'auto',
  },
  navButton: {
    backgroundColor: {
      default: 'var(--color-transparent)',
      ':hover': 'var(--color-surface-hover)',
    },
    borderColor: 'var(--color-transparent)',
    borderRadius: 'var(--radius-md)',
    borderStyle: 'solid',
    borderWidth: 1,
    color: 'var(--color-text-muted)',
    cursor: 'pointer',
    fontFamily: 'inherit',
    fontSize: 'var(--font-size-md)',
    fontWeight: 'var(--font-weight-medium)',
    paddingBlock: 'var(--space-2)',
    paddingInline: 'var(--space-5)',
  },
  navButtonCurrent: {
    backgroundColor: {
      default: 'var(--color-accent-subtle)',
      ':hover': 'var(--color-accent-subtle)',
    },
    color: 'var(--color-text)',
    fontWeight: 'var(--font-weight-semibold)',
  },
  jobsNavButton: {
    alignItems: 'center',
    display: 'inline-flex',
    gap: 'var(--space-3)',
  },
  waitingCount: {
    backgroundColor: 'var(--color-status-warning-bg)',
    borderRadius: 'var(--radius-pill)',
    color: 'var(--color-status-warning-fg)',
    fontSize: 'var(--font-size-sm)',
    fontWeight: 'var(--font-weight-semibold)',
    lineHeight: 'var(--line-height-tight)',
    paddingInline: 'var(--space-3)',
  },
  // Its own full-width line under the title row.
  pluginNav: {
    alignItems: 'center',
    display: 'flex',
    flexBasis: '100%',
    flexWrap: 'wrap',
    gap: 'var(--space-2)',
    minWidth: 0,
  },
  pluginNavButton: {
    overflowWrap: 'anywhere',
    textAlign: 'start',
  },
});

type View = 'repos' | 'orphans' | 'settings' | 'pluginPage' | 'repo' | 'jobs' | 'job';

/** Which job's page is open, and the view it was opened from, which its breadcrumb starts with (ADR-0064 clause 7). */
interface OpenJob {
  pluginPath: string;
  jobId: string;
  origin: JobPageOrigin;
}

/** Which `nav.page` is open: the plugin's stored path and the page id (ADR-0049 clause 14). */
interface OpenNavPage {
  pluginPath: string;
  pageId: string;
}

/**
 * A page opened with input from a list row or an action: one in-app history
 * entry above the nav page or repo page shown (ADR-0069 clause 1). App keeps a
 * stack of them. Back navigation and the breadcrumb remove entries, and any
 * other navigation clears the stack.
 */
export interface PageInputRoute {
  pluginPath: string;
  /** The page id of the page opened. */
  viewId: string;
  /** The repo the opened page shows, or `null` for a `nav.page`. */
  repoRealpath: string | null;
  input: PageInput;
  /** The page id of the page whose row or action opened this one. */
  fromViewId: string;
}

/** Which repo page is open, by realpath (ADR-0064 clause 8), and the tab asked for; `null` means its first tab. */
interface OpenRepo {
  realpath: string;
  tab: RepoPageTab | null;
}

const MISSING_PAGE: PluginRunResult<PluginStatus> = {
  ok: false,
  kind: 'STALE',
  message: "The plugin's latest describe declares no such page.",
  stderr: '',
};

const PAGE_NEEDS_REPO: PluginRunResult<PluginStatus> = {
  ok: false,
  kind: 'STALE',
  message: 'This page shows one repo, and the action that opens it has none.',
  stderr: '',
};

const PAGE_UNREACHABLE: PluginRunResult<PluginStatus> = {
  ok: false,
  kind: 'SPAWN',
  message: PAGE_UNREACHABLE_MESSAGE,
  stderr: '',
};

/**
 * A page reply that an action button already asked for, held until the page
 * it opens asks for it. `key` joins the plugin path, the page id and, for a
 * repo page, the repo realpath with NUL. NUL can't appear in any of them, so
 * a nav page's key never matches a repo page's.
 */
interface PreloadedPage {
  key: string;
  answer: Promise<PluginRunResult<PluginStatus>>;
}

/** The held reply for `key`, used once. Any request clears what is held, so a later Refresh asks main again. */
function takePreloaded(held: { current: PreloadedPage | null }, key: string): Promise<PluginRunResult<PluginStatus>> | null {
  const page = held.current;
  held.current = null;
  return page?.key === key ? page.answer : null;
}

const isNavPage = (entry: NavPage, page: OpenNavPage | null): boolean =>
  page !== null && entry.pluginPath === page.pluginPath && entry.id === page.pageId;

/** The `repo.page` contribution that `page` names, if its plugin is enabled and still declares it. */
function findRepoPage(state: PluginState, page: OpenNavPage | null): HeldContribution | undefined {
  if (page === null) return undefined;
  return state.contributions.get(page.pluginPath)?.find((c) => c.kind === 'repo.page' && c.id === page.pageId);
}

/** The views with a text tab. Settings has a gear icon button instead (ADR-0034 clause 8). */
const TEXT_VIEWS: readonly { id: View; label: string }[] = [
  { id: 'repos', label: 'Repos' },
  { id: 'orphans', label: 'Orphaned notes' },
];

export interface AppProps {
  api: RepoDashboardApi;
  store?: ScanStore;
  /**
   * The enabled plugins' contributions and card results. The header lists their
   * `nav.page` entries, and each card's slot shows their `repo.card` results.
   */
  plugins?: PluginStore;
  /** The jobs the user started. App starts it on mount, so pass one that is not started yet. */
  jobs?: JobsStore;
}

export function App({ api, store: givenStore, plugins: givenPlugins, jobs: givenJobs }: AppProps) {
  const store = useMemo(() => givenStore ?? createScanStore(), [givenStore]);
  const state = useSyncExternalStore(store.subscribe, store.getState);
  const pluginStore = useMemo(() => givenPlugins ?? createPluginStore(), [givenPlugins]);
  const pluginState = useSyncExternalStore(pluginStore.subscribe, pluginStore.getState);
  const pageEntries = useMemo(() => navPages(pluginState), [pluginState]);
  const headerEntries = useMemo(() => navEntries(pluginState), [pluginState]);
  const jobsStore = useMemo(() => givenJobs ?? createJobsStore(api.jobs), [givenJobs, api]);
  useEffect(() => jobsStore.start(), [jobsStore]);
  const jobsState = useSyncExternalStore(jobsStore.subscribe, jobsStore.getState);
  // The nav count and the Repos waiting line both show this one number (ADR-0064 clause 4).
  const waitingCount = selectWaitingCount(jobsState, pluginState);

  // Main reconciles notes before it sends `scanFinished`, so notes reload then.
  const [scansFinished, setScansFinished] = useState(0);

  // Repos updated since the last scan started. That scan may have read them
  // before the merge, so App drops its result for them.
  const updatedSinceScanStart = useRef(new Set<string>());

  const worktreeRows = useMemo(() => createWorktreeRowsStore(api), [api]);

  // False until the cards may paint: a `contributions()` answer is in the
  // store, the newest call failed, or main reports no enabled plugin. Every
  // card then has its plugin slot from first paint (ADR-0049 clause 9).
  const [pluginsReady, setPluginsReady] = useState(false);

  // Only the newest `contributions()` answer is applied, so an older call
  // that resolves late can't bring back a plugin the user just disabled.
  // Because a newer call drops the older answer, a failed newest call asks
  // once more before it gives up, so the store doesn't keep an answer older
  // than both.
  const contributionsCall = useRef(0);
  const loadContributions = useCallback(async () => {
    const call = ++contributionsCall.current;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const enabled = await api.plugins.contributions();
        if (call !== contributionsCall.current) return;
        pluginStore.setContributions(enabled);
        setPluginsReady(true);
        return;
      } catch (error) {
        console.error('Could not read plugin contributions', error);
        if (call !== contributionsCall.current) return;
      }
    }
    setPluginsReady(true);
  }, [api, pluginStore]);

  // An answer to a call made before the approval can't list the plugin, and
  // `setContributions` would discard the results held for it. Dropping that
  // answer leaves them for the reload that follows the approve reply.
  const pluginApproving = useCallback(
    (path: string) => {
      contributionsCall.current += 1;
      pluginStore.markPendingApproval(path);
    },
    [pluginStore],
  );

  useEffect(() => {
    // The id of the newest `scanStarted`, as `scanFinished` carries none.
    let scanId: number | null = null;
    const unsubscribe = api.onScanEvent((event) => {
      if (event.type === 'scanStarted') {
        updatedSinceScanStart.current.clear();
        scanId = event.scanId ?? null;
        if (scanId !== null) pluginStore.scanStarted(scanId);
      }
      if ((event.type === 'repoDetails' || event.type === 'repoError') && updatedSinceScanStart.current.has(event.id)) {
        return;
      }
      store.dispatch(event);
      if (event.type === 'scanFinished') {
        // Only a finished scan's lists are whole; one repo's mid-scan result
        // must not close sections (ADR-0019 clause 5, ADR-0028).
        worktreeRows.reconcile(worktreeListsFromScan(store.getState().entries.values()));
        // Entries are keyed by realpath.
        if (scanId !== null) pluginStore.scanFinished(scanId, store.getState().entries.keys());
        // The scan may have run a plugin's first `describe`, which an earlier
        // answer had to leave out. Main runs no plugin to answer.
        void loadContributions();
        setScansFinished((count) => count + 1);
      }
    });
    const unsubscribeCounts = api.onHostCounts((message) => store.addHostCounts(message));
    const unsubscribeCards = api.plugins.onCardResult((result) => pluginStore.applyResult(result));
    // Subscribe first so no event from the launch scan is missed.
    api.startScan();
    // Asked after `startScan`, so main already runs the launch scan whose
    // `describe` calls the answer waits for.
    void loadContributions();
    api.plugins.list().then(
      (records) => {
        if (!records.some((record) => record.enabled)) setPluginsReady(true);
      },
      (error: unknown) => {
        console.error('Could not list plugins', error);
        setPluginsReady(true);
      },
    );
    return () => {
      unsubscribe();
      unsubscribeCounts();
      unsubscribeCards();
    };
  }, [api, store, worktreeRows, pluginStore, loadContributions]);

  // A reattach changes which entry a note shows on, so notes reload then too.
  const [notesChanged, setNotesChanged] = useState(0);
  const onNotesChanged = useCallback(() => setNotesChanged((count) => count + 1), []);

  const listPrefs = useListPrefs(api);
  const notes = useNotes(api, `${scansFinished}:${notesChanged}`);
  const groups = useGroups(api, scansFinished);
  const entries = useMemo(() => [...state.entries.values()], [state.entries]);
  const listedEntries = useMemo(() => selectListedEntries(state), [state]);
  const rootErrors = useMemo(() => Object.values(state.rootErrors), [state.rootErrors]);

  const [chosenView, setChosenView] = useState<View>('repos');
  // Bumped by every `setView` call, even one that keeps the view shown, and by
  // every page request from an action button. A page reply that arrives after a bump finds the user has moved
  // on, so `openActionPage` doesn't navigate for it.
  const navigation = useRef(0);
  // Pages opened with input, oldest first, above the nav page or repo page shown.
  const [inputRoutes, setInputRoutes] = useState<readonly PageInputRoute[]>([]);
  const setView = useCallback((next: View) => {
    navigation.current += 1;
    setChosenView(next);
    setInputRoutes([]);
  }, []);
  // Keeps the first `length` input pages. A page reply still on its way then finds the user has moved on.
  const truncateInputRoutes = useCallback((length: number) => {
    navigation.current += 1;
    setInputRoutes((routes) => (routes.length > length ? routes.slice(0, length) : routes));
  }, []);
  const [openNavPage, setOpenNavPage] = useState<OpenNavPage | null>(null);
  const navPage = chosenView === 'pluginPage' ? pageEntries.find((entry) => isNavPage(entry, openNavPage)) : undefined;
  // A nav page the plugin store no longer lists, for example because its
  // plugin is no longer enabled, stops rendering (ADR-0047 clause 16). The
  // repo list shows instead, and the effect below forgets the page, so
  // listing it again doesn't reopen it. A repo page stays open; it drops the
  // plugin's tabs itself.
  const [openRepo, setOpenRepo] = useState<OpenRepo | null>(null);
  const [openJob, setOpenJob] = useState<OpenJob | null>(null);
  const pageGone =
    (chosenView === 'pluginPage' && navPage === undefined) ||
    (chosenView === 'repo' && openRepo === null) ||
    (chosenView === 'job' && openJob === null);
  const view: View = pageGone ? 'repos' : chosenView;
  useEffect(() => {
    if (!pageGone) return;
    setView('repos');
    setOpenNavPage(null);
    setOpenRepo(null);
    setOpenJob(null);
  }, [pageGone, setView]);
  const showJob = useCallback(
    (pluginPath: string, jobId: string, origin: JobPageOrigin) => {
      setOpenJob({ pluginPath, jobId, origin });
      setView('job');
    },
    [setView],
  );
  const showRepo: OpenRepoPage = useCallback(
    (realpath, tab) => {
      setOpenRepo({ realpath, tab: tab ?? null });
      setView('repo');
    },
    [setView],
  );
  const selectRepoTab = useCallback((tab: RepoPageTab | null) => {
    setOpenRepo((shown) => (shown === null ? shown : { ...shown, tab }));
  }, []);
  // The job page's breadcrumb parts. Each forgets the job, so the page is gone once the user leaves it.
  const jobCrumbs = useMemo(
    () => ({
      onOpenRepos: () => {
        setOpenJob(null);
        setView('repos');
      },
      onOpenJobs: () => {
        setOpenJob(null);
        setView('jobs');
      },
      onOpenRepo: (realpath: string, jobsTab: boolean) => {
        setOpenJob(null);
        showRepo(realpath, jobsTab ? { kind: 'jobs' } : undefined);
      },
    }),
    [setView, showRepo],
  );
  const preloadedPage = useRef<PreloadedPage | null>(null);
  // Bumped by each page an action button opens, so the page mounts afresh and
  // reads the reply even when it is the page already shown.
  const [pageVisit, setPageVisit] = useState(0);
  // A `nav.page` takes no repo, so this never passes one (ADR-0049 clause 14).
  const openNavPageView = useCallback(
    (pluginPath: string, pageId: string) =>
      takePreloaded(preloadedPage, `${pluginPath}\0${pageId}`) ?? api.plugins.openPage(pluginPath, pageId),
    [api],
  );
  const openRepoPageView = useCallback(
    (pluginPath: string, pageId: string, repoRealpath: string) =>
      takePreloaded(preloadedPage, `${pluginPath}\0${pageId}\0${repoRealpath}`) ??
      api.plugins.openPage(pluginPath, pageId, repoRealpath),
    [api],
  );
  // A page action or next step asks main for its page before showing it, so
  // a `STALE` reply can replace only the pressed button (ADR-0049 clause 14).
  // Any other reply opens the page, which shows it without asking again,
  // unless App navigated or another page action asked for a page while App
  // waited. A `nav.page` opens with no repo. A `repo.page` needs
  // the action's repo. When the repo is missing, or the plugin no longer
  // declares the page, App returns a `STALE` reply and doesn't call main.
  //
  // A target with non-empty input, from the page `withInput.fromViewId`,
  // instead pushes one `PageInputRoute` at once and resolves to `null`. The
  // input page asks main itself, after its cached result (ADR-0069 clause 8).
  // With `keepOnFailure`, which an input page passes, every failed reply
  // returns without navigating, so the input page and its history stay. A
  // reply that arrives after App navigated resolves to `null` then, so an
  // input page still mounted below a newer one records nothing.
  const openActionPage = useCallback(
    async (
      pluginPath: string,
      pageId: string,
      repo: string | null,
      withInput?: { input: PageInput | undefined; fromViewId: string; keepOnFailure?: boolean },
    ): Promise<PluginRunResult<PluginStatus> | null> => {
      const nav = pageEntries.some((entry) => isNavPage(entry, { pluginPath, pageId }));
      if (!nav && findRepoPage(pluginState, { pluginPath, pageId }) === undefined) return MISSING_PAGE;
      if (!nav && repo === null) return PAGE_NEEDS_REPO;
      const input = withInput?.input;
      if (withInput !== undefined && input !== undefined && Object.keys(input).length > 0) {
        navigation.current += 1;
        const route: PageInputRoute = { pluginPath, viewId: pageId, repoRealpath: nav ? null : repo, input, fromViewId: withInput.fromViewId };
        setInputRoutes((routes) => [...routes, route]);
        return null;
      }
      const request = ++navigation.current;
      const answer = (
        nav || repo === null ? api.plugins.openPage(pluginPath, pageId) : api.plugins.openPage(pluginPath, pageId, repo)
      ).catch(() => PAGE_UNREACHABLE);
      const reply = await answer;
      if (withInput?.keepOnFailure === true && request !== navigation.current) return null;
      const keep = !reply.ok && (reply.kind === 'STALE' || withInput?.keepOnFailure === true);
      if (keep || request !== navigation.current) return reply;
      setPageVisit((count) => count + 1);
      if (nav || repo === null) {
        preloadedPage.current = { key: `${pluginPath}\0${pageId}`, answer };
        setOpenNavPage({ pluginPath, pageId });
        setView('pluginPage');
      } else {
        preloadedPage.current = { key: `${pluginPath}\0${pageId}\0${repo}`, answer };
        showRepo(repo, { kind: 'plugin', pluginPath, pageId });
      }
      return reply;
    },
    [api, pageEntries, pluginState, setView, showRepo],
  );
  const backToRepos = useCallback(() => {
    setView('repos');
    setOpenRepo(null);
  }, [setView]);

  // Pages opened with input sit only on a nav page or a repo page.
  const inputHost = view === 'pluginPage' && navPage !== undefined ? 'nav' : view === 'repo' && openRepo !== null ? 'repo' : null;
  const inputShown = inputHost !== null && inputRoutes.length > 0;
  // Cmd+[, the mouse back button and the back swipe leave the top input page
  // for the view it was opened from (ADR-0069 clause 1). Elsewhere they do nothing.
  useBackNavigation(() => {
    if (inputShown) truncateInputRoutes(inputRoutes.length - 1);
  }, api);
  /** The page's title from the plugin's latest `describe`, or its id. */
  const pageLabel = (pluginPath: string, pageId: string): string =>
    pluginState.contributions
      .get(pluginPath)
      ?.find((c) => (c.kind === 'repo.page' || c.kind === 'nav.page') && c.id === pageId)?.title ?? pageId;
  /**
   * The breadcrumb parts before the title of the input page at `index`: on a
   * repo page, Repos and the repo, then the page each entry up to `index` was
   * opened from. Each part returns to its view (ADR-0069 clause 2).
   */
  const inputCrumbs = (index: number): BreadcrumbPart[] => {
    const repoParts: BreadcrumbPart[] =
      inputHost === 'repo' && openRepo !== null
        ? [
            { label: 'Repos', onSelect: backToRepos },
            { label: state.entries.get(openRepo.realpath)?.name ?? openRepo.realpath, onSelect: () => showRepo(openRepo.realpath) },
          ]
        : [];
    const pageParts = inputRoutes.slice(0, index + 1).map((route, depth) => ({
      label: pageLabel(route.pluginPath, route.fromViewId),
      onSelect: () => truncateInputRoutes(depth),
    }));
    return [...repoParts, ...pageParts];
  };
  const inputPageHandlers = (route: PageInputRoute): PluginActionHandlers => ({
    declared: pluginState.actions.get(route.pluginPath),
    runAction: api.jobs.runAction,
    // A nav page takes no repo, so its jobs belong under Jobs.
    onOpenJob: (jobId) => showJob(route.pluginPath, jobId, route.repoRealpath === null ? 'jobs' : 'repos'),
    // The input page shows a failed open itself, in place of its result.
    openPage: (pageId, input) =>
      openActionPage(route.pluginPath, pageId, route.repoRealpath, { input, fromViewId: route.viewId, keepOnFailure: true }),
  });

  // A card action may name a `nav.page` of the same plugin (ADR-0049 clause
  // 11). Main answers `STALE` to a `nav.page` opened with a repo, so that
  // target opens the plugin's nav page with no repo instead. Any other target
  // opens the repo page on that page's tab. When the repo has no such tab,
  // the repo page shows a `STALE` card there and never asks main.
  const pluginCards = useMemo(
    () => ({
      state: pluginState,
      openPage: (pluginPath: string, pageId: string, repoRealpath: string) => {
        if (pageEntries.some((entry) => isNavPage(entry, { pluginPath, pageId }))) {
          setOpenNavPage({ pluginPath, pageId });
          setView('pluginPage');
          return;
        }
        showRepo(repoRealpath, { kind: 'plugin', pluginPath, pageId });
      },
      runAction: (request: RunActionRequest) => api.jobs.runAction(request),
      openJob: (pluginPath: string, jobId: string) => showJob(pluginPath, jobId, 'repos'),
    }),
    [pluginState, pageEntries, api, showJob, showRepo, setView],
  );

  // Settings reads the roots only on mount. Bump `rootsAdded` after a picker
  // add so it reads them again.
  const [rootsAdded, setRootsAdded] = useState(0);
  const addRoot = useCallback(async () => {
    const roots = await api.addRootViaPicker();
    if (roots !== null) setRootsAdded((count) => count + 1);
    return roots;
  }, [api]);
  const openSettings = useCallback(() => setView('settings'), [setView]);
  const openJobs = useCallback(() => setView('jobs'), [setView]);

  const [allowFastForward, setAllowFastForward] = useState(false);
  useEffect(() => {
    let mounted = true;
    api.getAllowFastForward().then(
      (on) => mounted && setAllowFastForward(on),
      (error: unknown) => console.error('Could not read Allow fast-forward', error),
    );
    return () => {
      mounted = false;
    };
  }, [api]);

  // `null` until main answers. The list waits for it, so every card has its
  // count slot on first paint (ADR-0043 clause 8).
  const [showHostCounts, setShowHostCounts] = useState<boolean | null>(null);
  useEffect(() => {
    let mounted = true;
    api.getShowHostCounts().then(
      (on) => mounted && setShowHostCounts(on),
      (error: unknown) => {
        console.error('Could not read Show issue and pull request counts', error);
        if (mounted) setShowHostCounts(false);
      },
    );
    return () => {
      mounted = false;
    };
  }, [api]);

  // Main reads the repo again after an update (ADR-0009 clause 7); the card
  // takes those details as if a scan had sent them.
  const fastForward = useMemo(
    () => ({
      api,
      enabled: allowFastForward,
      onUpdated: (id: string, details: RepoDetails) => {
        updatedSinceScanStart.current.add(id);
        store.applyUpdatedDetails(id, details);
      },
    }),
    [api, allowFastForward, store],
  );

  const content = (
    <main {...stylex.props(styles.main)}>
      <header {...stylex.props(styles.header)}>
        <h1 {...stylex.props(styles.title)}>Repo Dashboard</h1>
        <nav aria-label="Views" {...stylex.props(styles.nav)}>
          {TEXT_VIEWS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              aria-current={view === id ? 'page' : undefined}
              onClick={() => setView(id)}
              {...stylex.props(styles.navButton, controlStyles.focusRing, view === id && styles.navButtonCurrent)}
            >
              {label}
            </button>
          ))}
          {/* Always shown, whatever plugins are enabled (ADR-0064 clause 1). */}
          <button
            type="button"
            aria-current={view === 'jobs' ? 'page' : undefined}
            aria-label={waitingCount > 0 ? `Jobs, ${waitingCount} waiting for your answer` : undefined}
            onClick={openJobs}
            {...stylex.props(
              styles.navButton,
              styles.jobsNavButton,
              controlStyles.focusRing,
              view === 'jobs' && styles.navButtonCurrent,
            )}
          >
            Jobs
            {waitingCount > 0 && (
              <span data-testid="jobs-waiting-count" {...stylex.props(styles.waitingCount)}>
                {waitingCount}
              </span>
            )}
          </button>
          <IconButton
            icon={GearIcon}
            size="md"
            label="Settings"
            current={view === 'settings'}
            onClick={openSettings}
          />
        </nav>
        <LegendDialog />
        <RefreshButton scanning={state.scanning} onRefresh={() => api.startScan()} />
        {headerEntries.length > 0 && (
          <nav aria-label="Plugin pages" {...stylex.props(styles.pluginNav)}>
            {headerEntries.map((entry) => {
              const current = view === 'pluginPage' && isNavPage(entry, openNavPage);
              return (
                <button
                  // NUL can't appear in a path or a page id, so keys don't collide.
                  key={`${entry.pluginPath}\0${entry.id}`}
                  type="button"
                  aria-current={current ? 'page' : undefined}
                  onClick={() => {
                    setOpenNavPage({ pluginPath: entry.pluginPath, pageId: entry.id });
                    setView('pluginPage');
                  }}
                  {...stylex.props(
                    styles.navButton,
                    styles.pluginNavButton,
                    controlStyles.focusRing,
                    current && styles.navButtonCurrent,
                  )}
                >
                  {entry.title ?? entry.id}
                </button>
              );
            })}
          </nav>
        )}
      </header>
      {/* Both views stay mounted, so the search text survives a visit to Settings. */}
      <NoteLinksProvider value={api}>
        <div hidden={view !== 'repos'}>
          <OpenersProvider value={api}>
            <CommitsProvider value={api}>
              <NotesProvider value={notes}>
                <FastForwardProvider value={fastForward}>
                  <WorktreeRowsProvider value={worktreeRows}>
                    <RepoPageProvider value={api}>
                      <HostCountsProvider value={showHostCounts === true ? state.hostCounts : null}>
                        <PluginCardProvider value={pluginCards}>
                          <RepoPageNavProvider value={showRepo}>
                            <RepoList
                              entries={listedEntries}
                              foundEntries={entries}
                              commitTimes={state.commitTimes}
                              lastFinishedScanRepos={state.lastFinishedScanRepos}
                              finding={
                                (state.discovering && state.listed.size === 0) || showHostCounts === null || !pluginsReady
                              }
                              groups={groups.groups}
                              members={groups.members}
                              groupsLoaded={groups.loaded}
                              scanning={state.scanning}
                              rootErrors={rootErrors}
                              folderErrors={state.folderErrors}
                              finishedRoots={state.finishedRoots}
                              scanError={state.scanError}
                              prefs={listPrefs.prefs}
                              onPrefsChange={listPrefs.updatePrefs}
                              foldedSections={listPrefs.foldedSections}
                              onFoldedSectionsChange={listPrefs.setFoldedSections}
                              onAddRoot={addRoot}
                              onOpenSettings={openSettings}
                              waitingCount={waitingCount}
                              onOpenJobs={openJobs}
                            />
                          </RepoPageNavProvider>
                        </PluginCardProvider>
                      </HostCountsProvider>
                    </RepoPageProvider>
                  </WorktreeRowsProvider>
                </FastForwardProvider>
              </NotesProvider>
            </CommitsProvider>
          </OpenersProvider>
        </div>
        <div hidden={view !== 'orphans'}>
          <OrphanedNotesView
            api={api}
            entries={entries}
            noteTexts={notes.texts}
            reloadKey={scansFinished}
            onNotesChanged={onNotesChanged}
          />
        </div>
      </NoteLinksProvider>
      {navPage !== undefined && (
        // Hidden, not unmounted, under a page opened with input, so going back shows it as it was.
        <div hidden={inputShown}>
          <PluginNavPage
            // A new key for another page, so its first call and result start fresh.
            key={`${navPage.pluginPath}\0${navPage.id}\0${pageVisit}`}
            openPage={openNavPageView}
            pluginPath={navPage.pluginPath}
            pageId={navPage.id}
            title={navPage.title ?? navPage.id}
            actionHandlers={{
              declared: pluginState.actions.get(navPage.pluginPath),
              runAction: api.jobs.runAction,
              // A nav page takes no repo, so its jobs belong under Jobs.
              onOpenJob: (jobId) => showJob(navPage.pluginPath, jobId, 'jobs'),
              openPage: (pageId, input) => openActionPage(navPage.pluginPath, pageId, null, { input, fromViewId: navPage.id }),
            }}
            openLink={api.plugins.openLink}
          />
        </div>
      )}
      {view === 'repo' && openRepo !== null && (
        <div hidden={inputShown}>
          <RepoPage
            // A new key for another repo, so its tabs start fresh.
            key={openRepo.realpath}
            realpath={openRepo.realpath}
            entry={state.entries.get(openRepo.realpath)}
            plugins={pluginState}
            tab={openRepo.tab}
            onSelectTab={selectRepoTab}
            onOpenRepos={backToRepos}
            openPage={openRepoPageView}
            actionHandlers={(pluginPath, fromViewId) => ({
              declared: pluginState.actions.get(pluginPath),
              runAction: api.jobs.runAction,
              onOpenJob: (jobId) => showJob(pluginPath, jobId, 'repos'),
              openPage: (pageId, input) => openActionPage(pluginPath, pageId, openRepo.realpath, { input, fromViewId }),
            })}
            runAction={api.jobs.runAction}
            onOpenJob={(pluginPath, jobId) => showJob(pluginPath, jobId, 'repos')}
            visit={pageVisit}
            openLink={api.plugins.openLink}
          />
        </div>
      )}
      {inputHost !== null &&
        inputRoutes.map((route, index) => (
          // Every entry stays mounted and only the top one shows, so going back shows the one below as it was.
          <div key={index} hidden={index !== inputRoutes.length - 1}>
            <PluginInputPage
              openPage={api.plugins.openPage}
              cachedPage={api.plugins.cachedPage}
              pluginPath={route.pluginPath}
              pageId={route.viewId}
              repoRealpath={route.repoRealpath}
              input={route.input}
              crumbs={inputCrumbs(index)}
              actionHandlers={inputPageHandlers(route)}
              openLink={api.plugins.openLink}
            />
          </div>
        ))}
      {view === 'jobs' && (
        <JobsView
          plugins={pluginState}
          repoName={(realpath) => state.entries.get(realpath)?.name}
          runAction={api.jobs.runAction}
          onOpenJob={(pluginPath, jobId) => showJob(pluginPath, jobId, 'jobs')}
        />
      )}
      {view === 'job' && openJob !== null && (
        <JobThreadPage
          // A new key for another job, so its openJob call and reply start fresh (ADR-0056 clause 8).
          key={`${openJob.pluginPath}\0${openJob.jobId}`}
          pluginPath={openJob.pluginPath}
          jobId={openJob.jobId}
          actions={pluginState.actions.get(openJob.pluginPath)}
          needsReview={!isPluginEnabled(pluginState, openJob.pluginPath)}
          jobs={api.jobs}
          openLink={api.plugins.openLink}
          onOpenJob={(jobId) => showJob(openJob.pluginPath, jobId, openJob.origin)}
          openPage={(pageId, repo) => openActionPage(openJob.pluginPath, pageId, repo)}
          origin={openJob.origin}
          repoName={(realpath) => state.entries.get(realpath)?.name}
          {...jobCrumbs}
        />
      )}
      <div hidden={view !== 'settings'}>
        <SettingsView
          api={api}
          groups={groups}
          reloadKey={rootsAdded}
          onAllowFastForwardChange={setAllowFastForward}
          onShowHostCountsChange={setShowHostCounts}
          onPluginsChanged={loadContributions}
          onPluginApproving={pluginApproving}
          onPluginDisabled={pluginStore.pluginDisabledInSettings}
        />
      </div>
      {/* One message for every view, so a change in Settings shows it too. */}
      <UndoMessage />
    </main>
  );

  // One help dialog for the whole app, opened by every FetchHelpLink (ADR-0038 clause 3).
  return (
    <FetchHelpProvider>
      <JobsStoreProvider value={jobsStore}>
        <GroupsProvider value={groups}>{content}</GroupsProvider>
      </JobsStoreProvider>
    </FetchHelpProvider>
  );
}
