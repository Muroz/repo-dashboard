// @vitest-environment jsdom
// Settings, the Jobs view, the repo page and the job page each open with one
// PageHeader. The Jobs view and the repo page draw their section titles with
// SectionHeading, and show EmptyState for an empty job list from jobList.ts
// (ADR-0071 clauses 2, 4, 8 and 9).

import '../../src/renderer/notes/testDom';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginAction, PluginJobRecord, RepoDetails, RepoEntry } from '../../src/shared/types';
import { JobThreadPage, NEEDS_REVIEW_LABEL } from '../../src/renderer/plugins/JobThreadPage';
import { Button, type ButtonProps } from '../../src/renderer/components/patterns/Button';
import { JOB_EMPTY_MESSAGES, type JobGroupId } from '../../src/renderer/selectors/jobList';
import { createJobsStore, initialJobsState, jobsLoaded, JobsStoreProvider, type JobsState } from '../../src/renderer/store/jobsStore';
import { initialPluginState, setContributions, type EnabledPlugin } from '../../src/renderer/store/pluginStore';
import { JobsView } from '../../src/renderer/views/JobsView';
import { REPO_NOT_SCANNED_MESSAGE, RepoPage } from '../../src/renderer/views/RepoPage';
import { renderFixedSettings } from '../../src/renderer/views/settings/settingsTesting';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const PLUGIN = '/plugins/flow';
const OFF_PLUGIN = '/plugins/off';
const REPO = '/code/app';
const pending = () => new Promise<never>(() => {});
const settle = () => act(async () => {});

const SHIP: PluginAction = { id: 'ship', label: 'Ship', scope: 'repo' };
const SYNC: PluginAction = { id: 'sync', label: 'Sync all', scope: 'none' };
const FLOW: EnabledPlugin = { path: PLUGIN, contributions: [], actions: [SHIP, SYNC] };
const LINT: PluginAction = { id: 'lint', label: 'Lint', scope: 'repo' };
const DEPLOY: PluginAction = { id: 'deploy', label: 'Deploy', scope: 'repo' };
// A second enabled plugin, so the Jobs tab's actions come from more than one plugin.
const SECOND: EnabledPlugin = { path: '/plugins/second', contributions: [], actions: [LINT, DEPLOY] };

const record = (jobId: string, over: Partial<PluginJobRecord> = {}): PluginJobRecord => ({
  pluginPath: PLUGIN,
  jobId,
  actionId: 'ship',
  input: {},
  repo: REPO,
  startedAt: '2026-12-01T10:00:00.000Z',
  state: 'done',
  history: { entries: [], dropped: 0 },
  lastOpenedAt: null,
  ...over,
});

const DETAILS: RepoDetails = {
  head: { kind: 'branch', name: 'main' },
  changes: { staged: 0, modified: 0, untracked: 0 },
  upstream: null,
  lastCommit: null,
  remoteUrl: null,
  webPageUrl: null,
  normalizedRemoteUrl: null,
  worktrees: [],
  projectTypes: [],
};

const ENTRY: RepoEntry = { id: REPO, name: 'app', path: REPO, displayPath: '~/code/app', status: 'loaded', details: DETAILS };

const GROUPS: [JobGroupId, string][] = [
  ['waiting', 'Waiting for you'],
  ['running', 'Running'],
  ['finished', 'Finished'],
];

/** One state, of those `groupOf` in jobList.ts maps to each group, that puts a record there. */
const STATE_IN: Record<JobGroupId, PluginJobRecord['state']> = { waiting: 'waiting', running: 'running', finished: 'done' };

/** The trimmed value of every text node under `root`. */
function textNodes(root: Node): string[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: string[] = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) texts.push(node.nodeValue?.trim() ?? '');
  return texts;
}

/** The classes a `Button` in `variant` renders with, from a container outside the document. */
function buttonClasses(variant: ButtonProps['variant']): string[] {
  const { container, unmount } = render(<Button variant={variant}>x</Button>, { container: document.createElement('div') });
  const classes = container.querySelector('button')!.className.split(' ');
  unmount();
  return classes;
}

/**
 * Which `Button` variant a button renders in: every class of the primary
 * Button makes it primary, and every class of the secondary Button without
 * those makes it secondary.
 */
function lookOf(button: HTMLElement): 'primary' | 'secondary' | 'other' {
  const has = (variant: ButtonProps['variant']) =>
    buttonClasses(variant).every((name) => name !== '' && button.classList.contains(name));
  if (has('primary')) return 'primary';
  return has('secondary') ? 'secondary' : 'other';
}

const pageHeaders = () => document.querySelectorAll('[data-testid="page-header"]');
const emptyStates = (scope: ParentNode = document) =>
  [...scope.querySelectorAll('[data-testid="empty-state"]')].map((element) => element.textContent);

function showJobsView(state: JobsState = initialJobsState, enabled: EnabledPlugin[] = [FLOW]) {
  render(
    <JobsStoreProvider value={createJobsStore(null, state)}>
      <JobsView
        plugins={setContributions(initialPluginState, enabled)}
        repoName={() => 'app'}
        runAction={vi.fn(pending)}
        onOpenJob={vi.fn()}
      />
    </JobsStoreProvider>,
  );
}

describe('the Settings view', () => {
  it('renders exactly one PageHeader titled Settings as the first element child of its root', async () => {
    const { container } = await renderFixedSettings();
    const root = container.firstElementChild!;
    expect(pageHeaders()).toHaveLength(1);
    expect(root.firstElementChild).toBe(pageHeaders()[0]);
    expect(within(root.firstElementChild as HTMLElement).getByRole('heading', { level: 1 }).textContent).toBe('Settings');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });
});

describe('the Jobs view', () => {
  it('renders exactly one PageHeader titled Jobs as the first element child of its root', () => {
    showJobsView();
    const root = screen.getByRole('region', { name: 'Jobs' });
    expect(pageHeaders()).toHaveLength(1);
    expect(root.firstElementChild).toBe(pageHeaders()[0]);
    expect(within(root.firstElementChild as HTMLElement).getByRole('heading', { level: 1 }).textContent).toBe('Jobs');
  });

  it('draws each group title as a SectionHeading inside the region of the same name', () => {
    showJobsView();
    const headings = screen.getAllByTestId('section-heading');
    expect(headings.map((heading) => heading.textContent)).toEqual(GROUPS.map(([, label]) => label));
    for (const [, label] of GROUPS) {
      const region = screen.getByRole('region', { name: label });
      expect(within(region).getByTestId('section-heading').textContent).toBe(label);
    }
  });

  it('shows the EmptyState line of every group when the store holds no jobs', () => {
    showJobsView();
    for (const [id, label] of GROUPS) {
      expect(emptyStates(screen.getByRole('region', { name: label }))).toEqual([JOB_EMPTY_MESSAGES[id]]);
    }
    expect(screen.queryAllByTestId('job-row')).toEqual([]);
  });

  it.each(GROUPS)('shows one EmptyState under the %s group heading, and no row there, when only that group is empty', (empty) => {
    const records = GROUPS.filter(([id]) => id !== empty).map(([id]) => record(`job-${id}`, { state: STATE_IN[id] }));
    showJobsView(jobsLoaded(initialJobsState, records));
    for (const [id, name] of GROUPS) {
      const region = screen.getByRole('region', { name });
      const rows = within(region).queryAllByTestId('job-row');
      if (id === empty) {
        expect(emptyStates(region)).toEqual([JOB_EMPTY_MESSAGES[id]]);
        expect(rows).toEqual([]);
        const heading = within(region).getByTestId('section-heading');
        const line = within(region).getByTestId('empty-state');
        expect(heading.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      } else {
        expect(emptyStates(region)).toEqual([]);
        expect(rows).toHaveLength(1);
      }
    }
  });

  it("lists a disabled plugin's job in its group and shows no EmptyState there", () => {
    showJobsView(jobsLoaded(initialJobsState, [record('job-off', { pluginPath: OFF_PLUGIN })]));
    const finished = screen.getByRole('region', { name: 'Finished' });
    expect(within(finished).getAllByTestId('job-row')).toHaveLength(1);
    expect(emptyStates(finished)).toEqual([]);
  });

  it('keeps the accessible name of the view and of each group region', () => {
    showJobsView(jobsLoaded(initialJobsState, [record('job-a')]));
    expect(screen.getByRole('region', { name: 'Jobs' })).toBeTruthy();
    for (const [, label] of GROUPS) expect(screen.getByRole('region', { name: label })).toBeTruthy();
  });
});

interface RepoPageOptions {
  entry?: RepoEntry | undefined;
  records?: PluginJobRecord[];
  enabled?: EnabledPlugin[];
}

async function showRepoPage(options: RepoPageOptions = {}) {
  const { records = [], enabled = [] } = options;
  // `entry: undefined` stands for a repo missing from the scan, so only a left-out key takes the default.
  const entry = 'entry' in options ? options.entry : ENTRY;
  const openPage = vi.fn(pending);
  const onOpenRepos = vi.fn();
  render(
    <JobsStoreProvider value={createJobsStore(null, jobsLoaded(initialJobsState, records))}>
      <RepoPage
        realpath={REPO}
        entry={entry}
        plugins={setContributions(initialPluginState, enabled)}
        tab={{ kind: 'jobs' }}
        onSelectTab={vi.fn()}
        onOpenRepos={onOpenRepos}
        openPage={openPage}
        actionHandlers={() => ({ declared: undefined, runAction: vi.fn(pending), onOpenJob: vi.fn(), openPage: vi.fn(pending) })}
        runAction={vi.fn(pending)}
        onOpenJob={vi.fn()}
        visit={0}
      />
    </JobsStoreProvider>,
  );
  await settle();
  return { openPage, onOpenRepos };
}

const breadcrumb = () => screen.getByRole('navigation', { name: 'Breadcrumb' });
const jobsPanel = () => screen.getByRole('tabpanel', { name: 'Jobs' });

describe('the repo page', () => {
  it.each<[string, RepoEntry | undefined, string]>([
    ['a scanned repo, titled with its name', ENTRY, 'app'],
    ['a repo missing from the scan, titled with its realpath', undefined, REPO],
  ])('renders one PageHeader as the first child of the page root, after the breadcrumb, for %s', async (_name, entry, title) => {
    await showRepoPage({ entry });
    const root = screen.getByRole('region', { name: `Repo ${title}` });
    expect(pageHeaders()).toHaveLength(1);
    expect(root.firstElementChild).toBe(pageHeaders()[0]);
    expect(within(root.firstElementChild as HTMLElement).getByRole('heading', { level: 1 }).textContent).toBe(title);
    expect(root.previousElementSibling).toBe(breadcrumb());
    expect(root.contains(breadcrumb())).toBe(false);
    expect(breadcrumb().textContent).toBe(`Repos›${title}`);
    if (entry === undefined) expect(within(root).getByRole('status').textContent).toBe(REPO_NOT_SCANNED_MESSAGE);
  });

  it('still opens the Repos view from the breadcrumb', async () => {
    const { onOpenRepos } = await showRepoPage();
    fireEvent.click(within(breadcrumb()).getByRole('button', { name: 'Repos' }));
    expect(onOpenRepos).toHaveBeenCalledOnce();
  });

  it.each<[string, PluginJobRecord[]]>([
    ['the store holds no job', []],
    ['the store holds jobs only for another repo or no repo', [record('elsewhere', { repo: '/code/other' }), record('free', { repo: null })]],
  ])('shows one EmptyState with the repo line on the Jobs tab when %s', async (_name, records) => {
    await showRepoPage({ records });
    expect(emptyStates(jobsPanel())).toEqual([JOB_EMPTY_MESSAGES.repo]);
    expect(within(jobsPanel()).queryAllByTestId('job-row')).toEqual([]);
    expect(within(jobsPanel()).queryByRole('list')).toBeNull();
  });

  it("keeps the Jobs tab's action buttons beside the EmptyState", async () => {
    await showRepoPage({ enabled: [FLOW] });
    expect(emptyStates(jobsPanel())).toEqual([JOB_EMPTY_MESSAGES.repo]);
    const actions = within(jobsPanel()).getByRole('group', { name: 'Actions' });
    expect(within(actions).getAllByRole('button').map((button) => button.title)).toEqual(['Ship']);
  });

  it('lists jobs from a plugin that is not enabled, as needing review, and shows no EmptyState', async () => {
    await showRepoPage({
      enabled: [FLOW],
      records: [record('off-done', { pluginPath: OFF_PLUGIN }), record('off-run', { pluginPath: OFF_PLUGIN, state: 'running' })],
    });
    const rows = within(jobsPanel()).getAllByTestId('job-row');
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => within(row).queryByText(NEEDS_REVIEW_LABEL) !== null)).toBe(true);
    expect(emptyStates(jobsPanel())).toEqual([]);
  });

  it('shows no EmptyState when the repo has jobs of an enabled plugin', async () => {
    await showRepoPage({ enabled: [FLOW], records: [record('job-a')] });
    expect(within(jobsPanel()).getAllByTestId('job-row')).toHaveLength(1);
    expect(emptyStates(jobsPanel())).toEqual([]);
  });

  it('keeps the accessible name of the page root', async () => {
    await showRepoPage();
    expect(screen.getByRole('region', { name: 'Repo app' })).toBeTruthy();
  });

  it.each<[string, PluginJobRecord[]]>([
    ['no job', []],
    ['jobs', [record('job-a'), record('job-b', { state: 'running' })]],
  ])('draws no heading and no repo name or realpath in the Jobs tab panel when the repo has %s', async (_name, records) => {
    await showRepoPage({ enabled: [FLOW, SECOND], records });
    const panel = jobsPanel();
    expect(panel.querySelectorAll('h1, h2, h3, h4, h5, h6')).toHaveLength(0);
    expect(panel.querySelectorAll('[data-testid="section-heading"]')).toHaveLength(0);
    const texts = textNodes(panel);
    expect(texts).not.toContain(ENTRY.name);
    expect(texts).not.toContain(REPO);
    // The job rows still sit under the names that specs find them by.
    expect(within(panel).getByRole('region', { name: 'Jobs' })).toBeTruthy();
    if (records.length > 0) expect(within(panel).getByRole('list', { name: 'Jobs' })).toBeTruthy();
  });

  it("draws the Jobs tab's first repo action as primary and every later one as secondary", async () => {
    await showRepoPage({ enabled: [FLOW, SECOND] });
    const buttons = within(within(jobsPanel()).getByRole('group', { name: 'Actions' })).getAllByRole('button');
    expect(buttons.map((button) => button.title)).toEqual(['Ship', 'Lint', 'Deploy']);
    expect(buttons.map(lookOf)).toEqual(['primary', 'secondary', 'secondary']);
    expect(buttons.map((button) => button.dataset.variant)).toEqual(['primary', 'secondary', 'secondary']);
  });

  it('draws a lone repo action as primary', async () => {
    await showRepoPage({ enabled: [FLOW] });
    const buttons = within(within(jobsPanel()).getByRole('group', { name: 'Actions' })).getAllByRole('button');
    expect(buttons.map(lookOf)).toEqual(['primary']);
  });

  it('keeps the Actions group and one EmptyState line on the Jobs tab when the repo has no job', async () => {
    await showRepoPage({ enabled: [FLOW, SECOND] });
    expect(within(jobsPanel()).getAllByRole('group', { name: 'Actions' })).toHaveLength(1);
    expect(emptyStates(jobsPanel())).toEqual([JOB_EMPTY_MESSAGES.repo]);
  });
});

describe('the job page', () => {
  it.each<[string, PluginJobRecord | null, string]>([
    ['a recorded job, titled with its action label', record('job-1', { state: 'running' }), 'Ship'],
    ['a job the store does not hold, titled with its id', null, 'job-1'],
  ])('renders one PageHeader as the first element child of the page root, after the breadcrumb, for %s', async (_name, job, title) => {
    const jobs = {
      openJob: vi.fn(pending),
      markJobOpened: vi.fn(pending),
      answer: vi.fn(pending),
      cancel: vi.fn(pending),
      runAction: vi.fn(pending),
    };
    render(
      <JobsStoreProvider value={createJobsStore(null, jobsLoaded(initialJobsState, job === null ? [] : [job]))}>
        <JobThreadPage
          pluginPath={PLUGIN}
          jobId="job-1"
          actions={[SHIP]}
          needsReview={false}
          jobs={jobs}
          openLink={vi.fn(pending)}
          onOpenJob={vi.fn()}
          openPage={vi.fn(pending)}
          origin="repos"
          repoName={() => 'app'}
          onOpenRepos={vi.fn()}
          onOpenJobs={vi.fn()}
          onOpenRepo={vi.fn()}
        />
      </JobsStoreProvider>,
    );
    await settle();
    const root = screen.getByRole('region', { name: title });
    expect(pageHeaders()).toHaveLength(1);
    expect(root.firstElementChild).toBe(pageHeaders()[0]);
    expect(within(root.firstElementChild as HTMLElement).getByRole('heading', { level: 1 }).textContent).toBe(title);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(root.previousElementSibling).toBe(breadcrumb());
    expect(root.contains(breadcrumb())).toBe(false);
  });
});
