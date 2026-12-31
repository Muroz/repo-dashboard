// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { List, type ListRunTargets } from '../../src/renderer/plugins/List';
import { PluginActionButton } from '../../src/renderer/plugins/PluginActionButton';
import { ACTION_NOT_DECLARED, type PluginActionHandlers } from '../../src/renderer/plugins/PluginActionRow';
import { PluginNavPage } from '../../src/renderer/plugins/PluginNavPage';
import { PluginRepoPage } from '../../src/renderer/plugins/PluginRepoPage';
import { PluginView, type PluginViewJob } from '../../src/renderer/plugins/PluginView';
import { createJobsStore, initialJobsState, JobsStoreProvider, jobsLoaded } from '../../src/renderer/store/jobsStore';
import type { ListItem, ListPrimitive } from '../../src/shared/pluginViews';
import type {
  PluginAction,
  PluginJobRecord,
  PluginRunResult,
  PluginStatus,
  RunActionRequest,
  RunActionResult,
} from '../../src/shared/types';

afterEach(cleanup);

const PLAIN: ListPrimitive = {
  type: 'list',
  title: 'Branches',
  groups: [
    {
      title: 'Open',
      items: [
        { title: 'main' },
        { title: 'feature', detail: 'two commits ahead' },
        { title: 'fix', detail: 'one commit behind', meta: 'yesterday', tone: 'warning' },
      ],
    },
  ],
};

const PLUGIN = '/plugins/deploy';
const REPO = '/repos/app';

const SHIP: PluginAction = {
  id: 'ship',
  label: 'Ship it',
  scope: 'repo',
  confirm: 'Ship the main branch?',
  inputs: [
    { id: 'env', label: 'Environment', type: 'text' },
    { id: 'note', label: 'Release note', type: 'text' },
  ],
};
const QUICK: PluginAction = { id: 'quick', label: 'Quick', scope: 'repo' };

const record = (jobId: string, actionId: string): PluginJobRecord => ({
  pluginPath: PLUGIN,
  jobId,
  actionId,
  input: {},
  repo: REPO,
  startedAt: '2026-12-01T00:00:00.000Z',
  state: 'running',
  history: { entries: [], dropped: 0 },
  lastOpenedAt: null,
});

const started = (jobId = 'job-9'): RunActionResult => ({ ok: true, jobId, job: record(jobId, 'ship') });

const listOf = (item: ListItem): ListPrimitive => ({ type: 'list', groups: [{ items: [item] }] });

function runTargets(reply: RunActionResult | Promise<RunActionResult> = started(), declared: PluginAction[] = [SHIP, QUICK]) {
  const runAction = vi.fn(async (_request: RunActionRequest) => reply);
  const onOpenJob = vi.fn();
  const targets: ListRunTargets = { pluginPath: PLUGIN, repo: REPO, handlers: { declared, runAction, onOpenJob } };
  return { targets, runAction, onOpenJob };
}

const press = (element: HTMLElement) => act(async () => void fireEvent.click(element));
const dialog = () => screen.getByRole('dialog');

function fill(name: string, value: string) {
  const field = within(dialog()).getByRole('textbox', { name });
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
}

describe('a list row without a target', () => {
  // ADR-0068 clause 8: this snapshot of the rows came from the list component
  // before rows could carry targets. Never regenerate it. The list title is a
  // SectionHeading (ADR-0071 clause 4) and the group label is the list's
  // heading element (clause 5), so the snapshot starts at the rows' `ul`.
  it('renders the same markup as before rows could carry a target', () => {
    const { container } = render(<List primitive={PLAIN} />);
    expect(screen.getByTestId('section-heading').textContent).toBe('Branches');
    const rows = container.querySelector('ul')!;
    expect(rows.outerHTML).toMatchInlineSnapshot(`"<ul class="x78zum5 xdt5ytf xmgkybt xe8uvvx x1ghz6dp x1717udv"><li class="x1sci0ru x1t7ytsu x1im9wmf x78zum5 xdt5ytf xm15xud xeuugli x1ea1lah"><span class="xiuzu7u x1gujx4r x1ifaezc xj0a0fe">main</span></li><li class="x1sci0ru x1t7ytsu x1im9wmf x78zum5 xdt5ytf xm15xud xeuugli x1ea1lah"><span class="xiuzu7u x1gujx4r x1ifaezc xj0a0fe">feature</span><span class="x1nwqfl6 x1eqnyfr xrcjqr0 xj0a0fe">two commits ahead</span></li><li data-tone="warning" class="x1t7ytsu x1im9wmf x78zum5 xdt5ytf xm15xud xeuugli x1ea1lah xzw78ux" style="--x-borderInlineStartColor: var(--color-status-warning-fg);"><span class="xiuzu7u x1gujx4r x1ifaezc xj0a0fe">fix</span><span class="x1nwqfl6 x1eqnyfr xrcjqr0 xj0a0fe">one commit behind</span><span class="x1nwqfl6 x1eqnyfr xrcjqr0 xj0a0fe">yesterday</span></li></ul>"`);
  });

  it('renders the same markup when the caller gives target handlers, with no button, chevron or focus stop', () => {
    const before = render(<List primitive={PLAIN} />).container.innerHTML;
    cleanup();
    const { container } = render(<List primitive={PLAIN} onOpenPage={vi.fn()} runTargets={runTargets().targets} />);
    expect(container.innerHTML).toBe(before);
    expect(container.querySelector('button, svg, [tabindex]')).toBeNull();
  });

  it.each<[string, ListItem]>([
    ['a page target with no onOpenPage', { title: 'Open me', target: { page: 'detail' } }],
    ['a run target with no run handlers', { title: 'Run me', target: { run: 'ship' } }],
  ])('draws %s as a row without a target', (_case, item) => {
    const bare = render(<List primitive={listOf({ title: item.title })} />).container.innerHTML;
    cleanup();
    const { container } = render(<List primitive={listOf(item)} />);
    expect(container.innerHTML).toBe(bare);
  });
});

describe('a list row with a target', () => {
  const ITEM: ListItem = {
    title: 'Release <b>v2</b>',
    detail: 'two commits',
    meta: 'today',
    tone: 'accent',
    target: { page: 'release', input: { tag: 'v2' } },
  };

  it.each<[string, ListItem]>([
    ['a page target', ITEM],
    ['a run target', { ...ITEM, target: { run: 'ship' } }],
  ])('renders %s as exactly one button holding the text and nothing else interactive, ending with the chevron', (_case, item) => {
    const { container } = render(
      <List primitive={listOf(item)} onOpenPage={vi.fn()} runTargets={runTargets().targets} />,
    );
    const row = container.querySelector('li')!;
    const buttons = within(row).getAllByRole('button');
    expect(buttons).toHaveLength(1);
    const button = buttons[0]!;
    expect(row.children).toHaveLength(1);
    expect(row.firstElementChild).toBe(button);
    expect(button.getAttribute('type')).toBe('button');
    expect(button.querySelectorAll('a, button, input, select, textarea, [role], [tabindex]')).toHaveLength(0);
    // Hostile text stays text.
    expect(button.querySelector('b')).toBeNull();
    for (const text of ['Release <b>v2</b>', 'two commits', 'today']) {
      expect(within(button).getByText(text).tagName).toBe('SPAN');
    }
    const chevron = button.lastElementChild!;
    expect(chevron.tagName.toLowerCase()).toBe('svg');
    expect(chevron.querySelector('path')?.getAttribute('d')).toBe('m9 18 6-6-6-6');
    expect(chevron.getAttribute('aria-hidden')).toBe('true');
    expect(row.dataset.tone).toBe('accent');
  });

  it('takes Tab focus with no tabIndex, and Enter and Space each open it', async () => {
    const user = userEvent.setup();
    const onOpenPage = vi.fn();
    render(<List primitive={listOf(ITEM)} onOpenPage={onOpenPage} />);
    const button = screen.getByRole('button');
    expect(button.hasAttribute('tabindex')).toBe(false);
    expect(button.onkeydown).toBeNull();

    await user.tab();
    expect(document.activeElement).toBe(button);
    await user.keyboard('{Enter}');
    expect(onOpenPage).toHaveBeenCalledTimes(1);
    await user.keyboard(' ');
    expect(onOpenPage).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['{ page }', { page: 'release' }],
    ['{ page, input }', { page: 'release', input: { tag: 'v2', channel: 'beta' } }],
  ])('calls onOpenPage with the %s target object itself, never the row index', async (_case, target) => {
    const onOpenPage = vi.fn();
    const { targets, runAction } = runTargets();
    render(
      <List
        primitive={{ type: 'list', groups: [{ items: [{ title: 'first' }, { title: 'second', target }] }] }}
        onOpenPage={onOpenPage}
        runTargets={targets}
      />,
    );
    await press(screen.getByRole('button'));
    expect(onOpenPage).toHaveBeenCalledTimes(1);
    expect(onOpenPage.mock.calls[0]![0]).toBe(target);
    expect(runAction).not.toHaveBeenCalled();
  });
});

describe('a list row with a run target', () => {
  const RUN_ITEM: ListItem = { title: 'Ship staging', target: { run: 'ship', input: { env: 'staging' } } };

  /** The dialog's visible parts, which an action button and a row must share. */
  const dialogShape = () => ({
    text: dialog().textContent,
    buttons: within(dialog()).getAllByRole('button').map((button) => button.textContent),
    fields: within(dialog()).queryAllByRole('textbox').map((field) => (field as HTMLInputElement).labels?.[0]?.textContent),
  });

  it('opens the same dialog as an action button with the same target', async () => {
    const button = runTargets();
    render(
      <PluginActionButton
        pluginPath={PLUGIN}
        action={SHIP}
        repo={REPO}
        runAction={button.runAction}
        onOpenJob={button.onOpenJob}
        presetInput={{ env: 'staging' }}
      />,
    );
    await press(screen.getByRole('button', { name: 'Ship it' }));
    const fromButton = dialogShape();
    expect(fromButton.fields).toEqual(['Release note']);
    cleanup();

    render(<List primitive={listOf(RUN_ITEM)} runTargets={runTargets().targets} />);
    await press(screen.getByRole('button', { name: 'Ship staging' }));
    expect(dialogShape()).toEqual(fromButton);
  });

  it.each([
    ['{ run }', { run: 'ship' }, undefined],
    ['{ run, input }', { run: 'ship', input: { env: 'staging' } }, { env: 'staging' }],
  ])(
    'shows the %s dialog with preset input as text, and calls runAction once, only after Run',
    async (_case, target, presetInput) => {
      const { targets, runAction, onOpenJob } = runTargets();
      render(<List primitive={listOf({ title: 'Ship', target })} runTargets={targets} />);
      await press(screen.getByRole('button', { name: 'Ship' }));
      expect(within(dialog()).getByText('Ship the main branch?')).toBeTruthy();
      const preset = within(dialog()).queryByRole('definition');
      if (presetInput === undefined) {
        expect(preset).toBeNull();
        fill('Environment', 'prod');
      } else {
        expect(preset?.textContent).toBe('staging');
        expect(within(dialog()).queryByRole('textbox', { name: 'Environment' })).toBeNull();
      }
      expect(runAction).not.toHaveBeenCalled();
      fill('Release note', 'v2');
      await act(async () => {});
      expect(runAction).not.toHaveBeenCalled();

      await press(within(dialog()).getByRole('button', { name: 'Run' }));
      expect(runAction.mock.calls).toEqual([
        [
          {
            pluginPath: PLUGIN,
            actionId: 'ship',
            repo: REPO,
            input: presetInput === undefined ? { env: 'prod', note: 'v2' } : { note: 'v2' },
            ...(presetInput === undefined ? {} : { presetInput }),
          },
        ],
      ]);
      expect(onOpenJob.mock.calls).toEqual([['job-9']]);
      expect(screen.queryByRole('dialog')).toBeNull();
    },
  );

  it('sends nothing when the dialog closes', async () => {
    const { targets, runAction } = runTargets();
    render(<List primitive={listOf(RUN_ITEM)} runTargets={targets} />);
    await press(screen.getByRole('button', { name: 'Ship staging' }));
    await press(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(runAction).not.toHaveBeenCalled();
  });

  it.each<[string, ListItem, (() => Promise<void>) | null]>([
    ['an action that runs on the press', { title: 'Quick', target: { run: 'quick' } }, null],
    [
      'an action behind the dialog',
      RUN_ITEM,
      async () => {
        fill('Release note', 'v2');
        await press(within(dialog()).getByRole('button', { name: 'Run' }));
      },
    ],
  ])('shows the error card in the row in place of the dialog for a STALE reply to %s, and sends no second run call', async (_case, item, submit) => {
    const { targets, runAction, onOpenJob } = runTargets({ ok: false, kind: 'STALE', message: 'Gone <b>now</b>.' });
    const { container } = render(<List primitive={listOf(item)} runTargets={targets} />);
    await press(screen.getByRole('button', { name: item.title }));
    if (submit !== null) await submit();
    expect(runAction).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    const row = container.querySelector('li')!;
    const card = within(row).getByRole('group', { name: /Plugin/ });
    expect(card.dataset.kind).toBe('STALE');
    expect(within(card).getByText('Gone <b>now</b>.')).toBeTruthy();
    // Nothing is left to press, so no second call can go out.
    expect(within(row).queryByRole('button')).toBeNull();
    expect(runAction).toHaveBeenCalledTimes(1);
    expect(onOpenJob).not.toHaveBeenCalled();
  });

  it('shows any other failed reply in the dialog, as an action button does', async () => {
    const { targets } = runTargets({ ok: false, kind: 'REFUSED', message: 'No.' });
    render(<List primitive={listOf({ title: 'Quick', target: { run: 'quick' } })} runTargets={targets} />);
    await press(screen.getByRole('button', { name: 'Quick' }));
    expect(within(dialog()).getByRole('group', { name: /Plugin/ }).dataset.kind).toBe('REFUSED');
  });

  it.each<[string, NonNullable<ListItem['target']>, boolean]>([
    ['the same target', { run: 'quick' }, true],
    ['another action', { run: 'ship' }, false],
    ['the same action with other input', { run: 'quick', input: { env: 'staging' } }, false],
  ])('keeps a row’s STALE card on its row when the row at that position has %s', async (_case, nextTarget, keeps) => {
    const { targets } = runTargets({ ok: false, kind: 'STALE', message: 'Gone.' });
    const first: ListItem = { title: 'Quick', target: { run: 'quick' } };
    const { container, rerender } = render(<List primitive={listOf(first)} runTargets={targets} />);
    await press(screen.getByRole('button', { name: 'Quick' }));
    expect(container.querySelector('li [role="group"]')).not.toBeNull();

    rerender(<List primitive={listOf({ title: 'Next', target: nextTarget })} runTargets={targets} />);
    const row = container.querySelector('li')!;
    expect(within(row).queryByRole('group', { name: /Plugin/ }) !== null).toBe(keeps);
    expect(within(row).queryByRole('button', { name: 'Next' }) !== null).toBe(!keeps);
  });

  it('keeps two rows with the same target apart', async () => {
    const { targets } = runTargets({ ok: false, kind: 'STALE', message: 'Gone.' });
    const item: ListItem = { title: 'Quick', target: { run: 'quick' } };
    const { container } = render(
      <List primitive={{ type: 'list', groups: [{ items: [item, item] }] }} runTargets={targets} />,
    );
    await press(screen.getAllByRole('button', { name: 'Quick' })[0]!);
    const [first, second] = container.querySelectorAll('li');
    expect(within(first!).queryByRole('button')).toBeNull();
    expect(within(second!).getByRole('button', { name: 'Quick' })).toBeTruthy();
  });

  it('shows the error card in place of the row and sends no run call when the latest describe no longer declares the action', async () => {
    const { targets, runAction } = runTargets(started(), [QUICK]);
    const { container } = render(<List primitive={listOf(RUN_ITEM)} runTargets={targets} />);
    const row = container.querySelector('li')!;
    expect(within(row).queryByRole('button')).toBeNull();
    const card = within(row).getByRole('group', { name: /Plugin/ });
    expect(card.dataset.kind).toBe(ACTION_NOT_DECLARED.kind);
    expect(runAction).not.toHaveBeenCalled();
  });

  it('runs an action with no dialog on the press, and stays disabled while the request is out', async () => {
    let answer: (reply: RunActionResult) => void = () => {};
    const pending = new Promise<RunActionResult>((resolve) => (answer = resolve));
    const { targets, runAction, onOpenJob } = runTargets(pending);
    render(<List primitive={listOf({ title: 'Quick', target: { run: 'quick' } })} runTargets={targets} />);
    const row = screen.getByRole('button', { name: 'Quick' }) as HTMLButtonElement;
    await press(row);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(row.disabled).toBe(true);
    await press(row);
    expect(runAction).toHaveBeenCalledTimes(1);
    await act(async () => answer(started('job-3')));
    expect(row.disabled).toBe(false);
    expect(onOpenJob.mock.calls).toEqual([['job-3']]);
  });

  it('opens the running job, sending nothing, while the jobs store holds one for an action with no inputs', async () => {
    const store = createJobsStore(null, jobsLoaded(initialJobsState, [record('job-5', 'quick')]));
    const { targets, runAction, onOpenJob } = runTargets();
    render(
      <JobsStoreProvider value={store}>
        <List primitive={listOf({ title: 'Quick', target: { run: 'quick' } })} runTargets={targets} />
      </JobsStoreProvider>,
    );
    await press(screen.getByRole('button', { name: 'Quick' }));
    expect(onOpenJob.mock.calls).toEqual([['job-5']]);
    expect(runAction).not.toHaveBeenCalled();
  });
});

describe('the pages that draw lists', () => {
  const status: PluginRunResult<PluginStatus> = {
    ok: true,
    value: { protocolVersion: 1, primitives: [listOf({ title: 'Quick', target: { run: 'quick' } })] },
  };
  const handlers = (): PluginActionHandlers & { runAction: ReturnType<typeof vi.fn> } => ({
    declared: [QUICK],
    runAction: vi.fn(async (_request: RunActionRequest) => started()),
    onOpenJob: vi.fn(),
    openPage: vi.fn(),
  });

  it('a repo page sends a row run target with its repo', async () => {
    const actionHandlers = handlers();
    render(
      <PluginRepoPage
        openPage={async () => status}
        pluginPath={PLUGIN}
        pageId="overview"
        repoRealpath={REPO}
        title="Overview"
        actionHandlers={actionHandlers}
      />,
    );
    await press(await screen.findByRole('button', { name: 'Quick' }));
    expect(actionHandlers.runAction.mock.calls).toEqual([[{ pluginPath: PLUGIN, actionId: 'quick', repo: REPO, input: {} }]]);
  });

  it('a nav page sends a row run target with no repo', async () => {
    const actionHandlers = handlers();
    render(
      <PluginNavPage
        openPage={async () => status}
        pluginPath={PLUGIN}
        pageId="overview"
        title="Overview"
        actionHandlers={actionHandlers}
      />,
    );
    await press(await screen.findByRole('button', { name: 'Quick' }));
    expect(actionHandlers.runAction.mock.calls).toEqual([[{ pluginPath: PLUGIN, actionId: 'quick', repo: null, input: {} }]]);
  });

  const renderPage = (kind: 'repo' | 'nav', primitives: unknown[], actionHandlers: PluginActionHandlers) => {
    const reply: PluginRunResult<PluginStatus> = { ok: true, value: { protocolVersion: 1, primitives } };
    return kind === 'repo'
      ? render(
          <PluginRepoPage
            openPage={async () => reply}
            pluginPath={PLUGIN}
            pageId="overview"
            repoRealpath={REPO}
            title="Overview"
            actionHandlers={actionHandlers}
          />,
        )
      : render(
          <PluginNavPage
            openPage={async () => reply}
            pluginPath={PLUGIN}
            pageId="overview"
            title="Overview"
            actionHandlers={actionHandlers}
          />,
        );
  };

  it.each<['repo' | 'nav', string, { page: string; input?: Record<string, string> }]>([
    ['repo', '{ page }', { page: 'release' }],
    ['repo', '{ page, input }', { page: 'release', input: { tag: 'v2', channel: 'beta' } }],
    ['nav', '{ page }', { page: 'release' }],
    ['nav', '{ page, input }', { page: 'release', input: { tag: 'v2', channel: 'beta' } }],
  ])('a %s page hands a row’s %s target, page id and input, to its openPage handler', async (kind, _case, target) => {
    const actionHandlers = handlers();
    renderPage(kind, [listOf({ title: 'Release', target })], actionHandlers);
    await press(await screen.findByRole('button', { name: 'Release' }));
    const calls = (actionHandlers.openPage as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0]![0]).toBe('release');
    expect(calls[0]![1]).toBe(target.input);
    expect(actionHandlers.runAction).not.toHaveBeenCalled();
  });

  const runRow = listOf({ title: 'Ship staging', target: { run: 'ship', input: { env: 'staging' } } });
  const threadOf = (body: unknown[]) => ({
    type: 'thread',
    acceptsText: false,
    messages: [{ from: 'plugin', time: '2026-12-01T00:00:00.000Z', body }],
  });
  const jobWith = (runTargets?: ListRunTargets): PluginViewJob => ({
    pluginPath: PLUGIN,
    jobId: 'job-1',
    state: 'running',
    done: false,
    cancellable: false,
    jobs: { answer: vi.fn(), cancel: vi.fn(), message: vi.fn() },
    openLink: vi.fn(),
    runTargets,
  });

  it.each<[string, (body: unknown[]) => unknown[]]>([
    ['in the view’s own content', (body) => body],
    ['in a thread message body', (body) => [threadOf(body)]],
  ])('a job view hands its own onOpenPage and runTargets to a list %s', async (_case, wrap) => {
    const onOpenPage = vi.fn();
    const outer = runTargets();
    const fromJob = runTargets();
    const target = { page: 'release', input: { tag: 'v2' } };
    render(
      <PluginView
        primitives={wrap([listOf({ title: 'Release', target }), listOf({ title: 'Quick', target: { run: 'quick' } })])}
        job={jobWith(fromJob.targets)}
        onOpenPage={onOpenPage}
        runTargets={{ ...outer.targets, repo: null }}
      />,
    );
    await press(screen.getByRole('button', { name: 'Release' }));
    expect(onOpenPage.mock.calls).toHaveLength(1);
    expect(onOpenPage.mock.calls[0]![0]).toBe(target);
    await press(screen.getByRole('button', { name: 'Quick' }));
    expect(outer.runAction.mock.calls).toEqual([[{ pluginPath: PLUGIN, actionId: 'quick', repo: null, input: {} }]]);
    expect(fromJob.runAction).not.toHaveBeenCalled();
  });

  it.each<[string, unknown[]]>([
    ['in the job content itself', [runRow]],
    ['in a thread message body', [threadOf([runRow])]],
  ])('a job view opens the combined dialog for a row run target %s and runs on the job’s repo', async (_case, primitives) => {
    const { targets, runAction } = runTargets();
    render(<PluginView primitives={primitives} job={jobWith(targets)} />);
    await press(screen.getByRole('button', { name: 'Ship staging' }));
    expect(within(dialog()).getByText('Ship the main branch?')).toBeTruthy();
    expect(within(dialog()).getByRole('definition').textContent).toBe('staging');
    fill('Release note', 'v2');
    await press(within(dialog()).getByRole('button', { name: 'Run' }));
    expect(runAction.mock.calls).toEqual([
      [{ pluginPath: PLUGIN, actionId: 'ship', repo: REPO, input: { note: 'v2' }, presetInput: { env: 'staging' } }],
    ]);
  });

  describe('group labels', () => {
    const LABELLED: ListPrimitive = {
      type: 'list',
      title: 'Branches',
      groups: [
        { title: 'Open', items: [{ title: 'main' }] },
        { items: [{ title: 'loose' }] },
        { title: 'Merged', items: [{ title: 'old' }] },
      ],
    };
    const levelThree = (root: ParentNode) => [...root.querySelectorAll('[role="heading"][aria-level="3"]')];

    /** One label element per labelled group, each a `div` heading at level 3 that holds only its text and sits above the group's rows. */
    function expectGroupLabels(root: ParentNode, labels: string[]) {
      const found = levelThree(root);
      expect(found.map((element) => element.textContent)).toEqual(labels);
      for (const element of found) {
        expect(element.tagName).toBe('DIV');
        expect([...element.childNodes].map((node) => node.nodeType)).toEqual([Node.TEXT_NODE]);
        expect(element.nextElementSibling?.tagName).toBe('UL');
      }
    }

    it('draws one heading element per labelled group, and none for an unlabelled group, when List renders alone', () => {
      const { container } = render(<List primitive={LABELLED} />);
      expectGroupLabels(container, ['Open', 'Merged']);
      // The list title's SectionHeading is the only `h1` to `h6` element.
      expect([...container.querySelectorAll('h1, h2, h3, h4, h5, h6')]).toEqual([screen.getByTestId('section-heading')]);
      expect(screen.getAllByRole('heading', { level: 3 }).map((element) => element.textContent)).toEqual(['Open', 'Merged']);
    });

    it('draws the same group labels inside PluginView', () => {
      const { container } = render(<PluginView primitives={[LABELLED]} />);
      expectGroupLabels(container, ['Open', 'Merged']);
    });

    it('shows a group label of <b>x</b> as literal text', () => {
      const { container } = render(<List primitive={{ type: 'list', groups: [{ title: '<b>x</b>', items: [{ title: 'row' }] }] }} />);
      expectGroupLabels(container, ['<b>x</b>']);
      expect(container.querySelector('b')).toBeNull();
    });

    // Every primitive a page or a job can draw, with lists in the page content
    // and in a thread message body. Only the list groups' labels may be level 3.
    const EVERY_PRIMITIVE: unknown[] = [
      { type: 'badge', label: 'Badge', tone: 'neutral' },
      { type: 'stats', title: 'Stats', items: [{ label: 'Open', value: 3 }] },
      LABELLED,
      { type: 'table', title: 'Table', columns: ['Name'], rows: [['main']] },
      { type: 'code', title: 'Code', text: 'echo hi' },
      { type: 'diff', title: 'Diff', text: '--- a\n+++ b\n@@ -1 +1 @@\n-a\n+b' },
      { type: 'document', title: 'Document', markdown: '# One\n\n## Two\n\n### Three\n\n#### Four' },
      { type: 'decision', id: 'd1', title: 'Decide', summary: '### Summary heading', options: [{ id: 'go', label: 'Go' }] },
      { type: 'progress', phase: 'Building', fraction: 0.5, lines: ['line'] },
      {
        type: 'thread',
        id: 't1',
        acceptsText: false,
        messages: [{ id: 'm1', from: 'plugin', time: '2026-12-01T00:00:00.000Z', body: [{ type: 'list', groups: [{ title: 'In thread', items: [{ title: 'row' }] }] }] }],
      },
    ];

    it('finds level 3 heading elements only on list group labels when every primitive draws', () => {
      const store = createJobsStore(null);
      const { container } = render(
        <JobsStoreProvider value={store}>
          <PluginView primitives={EVERY_PRIMITIVE} job={{ ...jobWith(), state: 'waiting' }} />
        </JobsStoreProvider>,
      );
      // Each primitive drew, rather than an error card in its place.
      expect(container.querySelector('[data-kind]')).toBeNull();
      expectGroupLabels(container, ['Open', 'Merged', 'In thread']);
    });
  });

  it('PluginView hands onOpenPage to the lists it draws', async () => {
    const onOpenPage = vi.fn();
    const target = { page: 'release', input: { tag: 'v2' } };
    render(<PluginView primitives={[listOf({ title: 'Release', target })]} onOpenPage={onOpenPage} />);
    await press(screen.getByRole('button', { name: 'Release' }));
    expect(onOpenPage.mock.calls[0]![0]).toBe(target);
  });
});
