// @vitest-environment jsdom
// A plugin page draws exactly the primitives the plugin returns: given an
// empty result, the repo page and the nav page show their own chrome and
// nothing else, with no empty-state message (ADR-0058 clause 14). A page
// status's actions draw as buttons above the primitives, and a `STALE` reply
// to one of them replaces only that button (ADR-0062 clause 7). A finished
// job's page draws its outcome, summary and the `done` event's next steps, in
// that order, with no Back button (ADR-0064 clauses 5 and 6).

import '../../src/renderer/notes/testDom';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import type {
  PageInputCacheEntry,
  PluginAction,
  PluginCachedPageResult,
  PluginRunResult,
  PluginsApi,
  PluginStatus,
  PluginStatusAction,
  RepoDashboardApi,
  RunActionRequest,
  RunActionResult,
  ScanEvent,
} from '../../src/shared/types';
import type { PageInput } from '../../src/shared/pluginViews';
import { App } from '../../src/renderer/App';
import { controlStyles } from '../../src/renderer/components/controlStyles';
import { Button, type ButtonProps } from '../../src/renderer/components/patterns/Button';
import { PAGE_REQUEST_FAILED, PluginActionButton } from '../../src/renderer/plugins/PluginActionButton';
import { ACTION_NOT_DECLARED, type PluginActionHandlers } from '../../src/renderer/plugins/PluginActionRow';
import { PLUGIN_ERROR_TITLES } from '../../src/renderer/plugins/PluginErrorCard';
import { leadingHeadingRepeatsTitle, PluginInputPage } from '../../src/renderer/plugins/PluginInputPage';
import { pageTitle } from '../../src/renderer/plugins/pageTitle';
import { PAGE_UNREACHABLE_MESSAGE, PluginNavPage } from '../../src/renderer/plugins/PluginNavPage';
import { PluginRepoPage } from '../../src/renderer/plugins/PluginRepoPage';
import { PluginView } from '../../src/renderer/plugins/PluginView';
import { DOC_HEADING_LEVELS, DocumentView } from '../../src/renderer/plugins/DocumentView';
import { JobThreadPage } from '../../src/renderer/plugins/JobThreadPage';
import { applyPush, createJobsStore, initialJobsState, jobsLoaded, JobsStoreProvider } from '../../src/renderer/store/jobsStore';
import { createPluginStore, type EnabledPlugin } from '../../src/renderer/store/pluginStore';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const PLUGIN = '/plugins/alpha';
const REPO = '/code/app';
const FOLD_SCOPE = { pluginPath: PLUGIN, viewId: 'overview', repoRealpath: REPO };
type PageResult = PluginRunResult<PluginStatus>;

const EMPTY: PageResult = { ok: true, value: { protocolVersion: 0, primitives: [] } };
const settle = () => act(async () => {});
const pending = () => new Promise<never>(() => {});

const DECLARED: PluginAction[] = [
  { id: 'ship', label: 'Ship', scope: 'repo' },
  { id: 'lint', label: 'Lint', scope: 'repo' },
];

const status = (actions?: PluginStatusAction[]): PageResult => ({
  ok: true,
  value: {
    protocolVersion: 0,
    primitives: [{ type: 'badge', label: 'Primitive badge', tone: 'neutral' }],
    ...(actions === undefined ? {} : { actions }),
  },
});

const started = (jobId = 'job-9'): RunActionResult => ({
  ok: true,
  jobId,
  job: { pluginPath: PLUGIN, jobId, actionId: 'ship', input: {}, repo: REPO, startedAt: '2026-12-01T00:00:00.000Z', state: 'running', history: { entries: [], dropped: 0 }, lastOpenedAt: null },
});

interface MockHandlers extends PluginActionHandlers {
  runAction: Mock<PluginActionHandlers['runAction']>;
  onOpenJob: Mock<PluginActionHandlers['onOpenJob']>;
  openPage: Mock<PluginActionHandlers['openPage']>;
}

function handlers(over: Partial<MockHandlers> = {}): MockHandlers {
  return {
    declared: DECLARED,
    runAction: vi.fn(async (_request: RunActionRequest): Promise<RunActionResult> => started()),
    onOpenJob: vi.fn(),
    openPage: vi.fn(async (_pageId: string): Promise<PageResult> => EMPTY),
    ...over,
  };
}

function renderRepoPage(result: PageResult, actionHandlers = handlers()) {
  const openPage = vi.fn().mockResolvedValue(result);
  const store = createJobsStore(null);
  render(
    <JobsStoreProvider value={store}>
      <PluginRepoPage
        openPage={openPage}
        pluginPath={PLUGIN}
        pageId="overview"
        repoRealpath={REPO}
        title="Overview"
        actionHandlers={actionHandlers}
      />
    </JobsStoreProvider>,
  );
  return { openPage, store, actionHandlers };
}

function renderNavPage(result: PageResult, actionHandlers = handlers()) {
  const openPage = vi.fn().mockResolvedValue(result);
  render(
    <PluginNavPage openPage={openPage} pluginPath={PLUGIN} pageId="board" title="Board" actionHandlers={actionHandlers} />,
  );
  return { openPage, actionHandlers };
}

function renderInputPage(result: PageResult | Promise<PageResult>, actionHandlers = handlers(), input: PageInput = { q: 'bug' }) {
  const openPage = vi.fn(async () => result);
  render(
    <PluginInputPage
      openPage={openPage}
      cachedPage={async () => ({ entry: null })}
      pluginPath={PLUGIN}
      pageId="find"
      repoRealpath={null}
      input={input}
      crumbs={[{ label: 'Board', onSelect: () => {} }]}
      actionHandlers={actionHandlers}
    />,
  );
  return { openPage, actionHandlers };
}

/** The page's region, with the visible text of each element that holds text, in order. */
function pageTexts(): string[] {
  const region = screen.getByRole('region');
  return [...region.querySelectorAll('*')]
    .filter((element) => [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent!.trim() !== ''))
    .map((element) => element.textContent!.trim());
}

const actionRow = () => screen.getByRole('group', { name: 'Page actions' });
const rowLabels = () =>
  [...actionRow().children].map((child) => (child.getAttribute('role') === 'group' ? `card:${child.getAttribute('aria-label')}` : child.textContent));
const isBefore = (first: Element, second: Element) => (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
const click = (element: Element) => act(async () => void fireEvent.click(element));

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

describe('PluginActionButton props', () => {
  const page = { buttonLabel: 'Details', openPage: async () => null, onStale: () => {} };

  it('needs a variant without inCardSlot and takes no card-slot style prop', () => {
    const elements = [
      <PluginActionButton key="variant" {...page} variant="secondary" />,
      <PluginActionButton key="slot" {...page} inCardSlot />,
      // @ts-expect-error A button outside the card slot needs a variant.
      <PluginActionButton key="missing" {...page} />,
      // @ts-expect-error No card-slot style prop exists beside inCardSlot (ADR-0076 clause 17).
      <PluginActionButton key="slotStyle" {...page} inCardSlot slotStyle={controlStyles.link} />,
      // @ts-expect-error The variant replaces the old style prop.
      <PluginActionButton key="buttonStyle" {...page} variant="secondary" buttonStyle={controlStyles.link} />,
    ];
    expect(elements).toHaveLength(5);
  });
});

describe('a plugin page with no primitives', () => {
  it('the repo page tab shows nothing at all, with no Back button', async () => {
    const { openPage } = renderRepoPage(EMPTY);
    await settle();
    expect(openPage).toHaveBeenCalledOnce();
    expect(screen.queryByRole('status')).toBeNull();
    expect(pageTexts()).toEqual([]);
    expect(screen.getByRole('region').textContent).toBe('');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('the nav page shows only its title and Refresh button', async () => {
    const { openPage } = renderNavPage(EMPTY);
    await settle();
    expect(openPage).toHaveBeenCalledOnce();
    expect(screen.queryByRole('status')).toBeNull();
    expect(pageTexts()).toEqual(['Board', 'Refresh']);
    expect(screen.getByRole('region').textContent).toBe('BoardRefresh');
    expect(screen.queryByTestId('empty-state')).toBeNull();
  });
});

describe('plugin page titles', () => {
  const HOSTILE = '<b>x</b>';
  const titled = (title: string): unknown[] => [
    { type: 'list', title, groups: [{ title: 'Group label', items: [{ title: 'Row' }] }] },
    { type: 'table', title, columns: ['Col'], rows: [['cell']] },
    { type: 'document', title, markdown: '# a\n\n### c' },
  ];
  const sectionHeadings = () => screen.getAllByTestId('section-heading');

  it('draws the title of a list, a table and a document as a SectionHeading whose only child is the title text', () => {
    render(<PluginView foldScope={FOLD_SCOPE} primitives={[titled('Tasks')[0], titled('Branches')[1], titled('Guide')[2]]} />);
    expect(sectionHeadings().map((heading) => heading.textContent)).toEqual(['Tasks', 'Branches', 'Guide']);
    for (const heading of sectionHeadings()) {
      expect([...heading.childNodes].map((node) => node.nodeType)).toEqual([Node.TEXT_NODE]);
    }
  });

  it("keeps the document's DOC_HEADING_LEVELS headings, and draws no h3 or h4 outside the document content", () => {
    const { container } = render(<PluginView foldScope={FOLD_SCOPE} primitives={titled('Guide')} />);
    // The third SectionHeading is the document's, and the document content follows it.
    const content = sectionHeadings()[2]!.nextElementSibling!;
    expect(within(content as HTMLElement).getByText('a').tagName).toBe(DOC_HEADING_LEVELS[1].toUpperCase());
    expect(within(content as HTMLElement).getByText('c').tagName).toBe(DOC_HEADING_LEVELS[3].toUpperCase());
    const deep = [...container.querySelectorAll('h3, h4')];
    expect(deep.map((element) => element.textContent)).toEqual(['c']);
    expect(deep.every((element) => content.contains(element))).toBe(true);
  });

  it('shows a primitive title of <b>x</b> as literal text', () => {
    const { container } = render(<PluginView foldScope={FOLD_SCOPE} primitives={titled(HOSTILE)} />);
    expect(sectionHeadings().map((heading) => heading.textContent)).toEqual([HOSTILE, HOSTILE, HOSTILE]);
    expect(container.querySelector('b')).toBeNull();
  });

  it('draws the nav page title through PageHeader as the first element child of the page root', async () => {
    renderNavPage(EMPTY);
    await settle();
    const header = screen.getByRole('region', { name: 'Board' }).firstElementChild!;
    expect(header.getAttribute('data-testid')).toBe('page-header');
    expect(within(header as HTMLElement).getByRole('heading', { level: 1 }).textContent).toBe('Board');
  });

  it('shows a nav page title of <b>x</b> as literal text', async () => {
    const openPage = vi.fn().mockResolvedValue(EMPTY);
    render(<PluginNavPage openPage={openPage} pluginPath={PLUGIN} pageId="board" title={HOSTILE} actionHandlers={handlers()} />);
    await settle();
    const region = screen.getByRole('region', { name: HOSTILE });
    expect(screen.getByTestId('page-header-title').textContent).toBe(HOSTILE);
    expect(region.querySelector('b')).toBeNull();
  });
});

describe("the page header of a page opened with input", () => {
  const INPUT = { q: 'bug' };
  const page = (primitives: unknown[]): PageResult => ({ ok: true, value: { protocolVersion: 1, primitives } }) as PageResult;
  const markdownDoc = (markdown: string) => ({ type: 'document', markdown });
  const badge = (label: string) => ({ type: 'badge', label, tone: 'neutral' });
  const region = () => screen.getByRole('region');
  const headers = () => screen.getAllByTestId('page-header');
  /** Every heading element in the page, as tag and text, in order. */
  const headings = () => [...region().querySelectorAll('h1, h2, h3, h4, h5, h6')].map((element) => [element.tagName, element.textContent]);
  const tag = (level: keyof typeof DOC_HEADING_LEVELS) => DOC_HEADING_LEVELS[level].toUpperCase();

  it.each<[string, unknown[], PageInput]>([
    ['a document with a heading', [markdownDoc('# Bug walkthrough\n\nIntro.')], INPUT],
    ['a badge first', [badge('Bug 12'), markdownDoc('# Later')], INPUT],
    ['no primitives, from the input values joined', [], { q: 'bug', id: '12' }],
  ])('draws one PageHeader titled by pageTitle, as the first element after the breadcrumb, for %s', async (_case, primitives, input) => {
    renderInputPage(page(primitives), handlers(), input);
    await settle();
    const title = pageTitle(primitives, input);
    const [breadcrumb, header] = region().children;
    expect(breadcrumb!.getAttribute('aria-label')).toBe('Breadcrumb');
    expect(header!.getAttribute('data-testid')).toBe('page-header');
    expect(headers()).toHaveLength(1);
    expect(within(header as HTMLElement).getByRole('heading', { level: 1 }).textContent).toBe(title);
    expect([...screen.getByTestId('page-header-title').childNodes].map((node) => node.nodeType)).toEqual([Node.TEXT_NODE]);
  });

  it('shows the input title in the PageHeader while the page is still loading', async () => {
    renderInputPage(pending());
    await settle();
    expect(screen.getByTestId('plugin-page-placeholder')).toBeTruthy();
    expect(headers()).toHaveLength(1);
    expect(screen.getByTestId('page-header-title').textContent).toBe('bug');
  });

  it("leaves out the first document's leading heading that repeats the title, and draws every later heading at its shifted level", async () => {
    renderInputPage(page([markdownDoc('# Bug walkthrough\n\nIntro.\n\n## Steps\n\n# Bug walkthrough\n\n### Detail')]));
    await settle();
    expect(headings()).toEqual([
      ['H1', 'Bug walkthrough'],
      [tag(2), 'Steps'],
      // A later heading with the title's text is not the leading one, so it stays.
      [tag(1), 'Bug walkthrough'],
      [tag(3), 'Detail'],
    ]);
    expect(screen.getByText('Intro.')).toBeTruthy();
  });

  it('leaves out a leading heading whose raw Markdown is the title, and draws the title as literal text', async () => {
    renderInputPage(page([markdownDoc('# **Bold** <b>x</b>\n\nBody.')]));
    await settle();
    expect(screen.getByTestId('page-header-title').textContent).toBe('**Bold** <b>x</b>');
    expect(headings()).toEqual([['H1', '**Bold** <b>x</b>']]);
    expect(region().querySelector('b, strong')).toBeNull();
  });

  it.each<[string, unknown[], string, [string, string][]]>([
    [
      'a document whose first block is a paragraph',
      [markdownDoc('Intro.\n\n# Bug walkthrough')],
      'Bug walkthrough',
      [['H1', 'Bug walkthrough'], [tag(1), 'Bug walkthrough']],
    ],
    [
      'a document after a badge that gives the same title',
      [badge('Bug walkthrough'), markdownDoc('# Bug walkthrough')],
      'Bug walkthrough',
      [['H1', 'Bug walkthrough'], [tag(1), 'Bug walkthrough']],
    ],
    [
      'a leading heading with no text to show, so the title is the input',
      [markdownDoc('# ![logo](logo.png)\n\n## Steps')],
      'bug',
      [['H1', 'bug'], [tag(1), ''], [tag(2), 'Steps']],
    ],
  ])('keeps every document heading for %s', async (_case, primitives, title, expected) => {
    renderInputPage(page(primitives));
    await settle();
    expect(screen.getByTestId('page-header-title').textContent).toBe(title);
    expect(headings()).toEqual(expected);
  });

  it.each<[string, unknown[], string, boolean]>([
    ['a matching leading heading', [markdownDoc('# Alpha')], 'Alpha', true],
    ['a match once both are trimmed', [markdownDoc('#   Alpha  ')], ' Alpha ', true],
    ['a leading heading with other text', [markdownDoc('# Alpha')], 'Beta', false],
    ['a leading heading that only starts with the title', [markdownDoc('# Alpha two')], 'Alpha', false],
    ['an empty title and an empty heading', [markdownDoc('# ![x](y)')], '', false],
    ['a first block that is not a heading', [markdownDoc('Alpha\n\n# Alpha')], 'Alpha', false],
    ['a badge first', [badge('Alpha')], 'Alpha', false],
    ['a document with non-string markdown', [{ type: 'document', markdown: 7 }], 'Alpha', false],
    ['a first primitive that is not an object', ['# Alpha'], 'Alpha', false],
    ['no primitives', [], 'Alpha', false],
  ])('leadingHeadingRepeatsTitle answers right for %s', (_case, primitives, title, repeats) => {
    expect(leadingHeadingRepeatsTitle(primitives, title)).toBe(repeats);
  });

  it('DocumentView leaves out only a leading heading, and draws a document that starts with a paragraph in full', () => {
    const { rerender, container } = render(<DocumentView markdown={'# One\n\n## Two'} openLink={pending} omitLeadingHeading />);
    const shown = () => [...container.querySelectorAll('h2, h3, p')].map((element) => element.textContent);
    expect(shown()).toEqual(['Two']);
    rerender(<DocumentView markdown={'Lead.\n\n# One'} openLink={pending} omitLeadingHeading />);
    expect(shown()).toEqual(['Lead.', 'One']);
    rerender(<DocumentView markdown={'# One\n\n## Two'} openLink={pending} />);
    expect(shown()).toEqual(['One', 'Two']);
  });

  it('PluginView leaves out the leading heading only for the first primitive', () => {
    const { container } = render(
      <PluginView foldScope={FOLD_SCOPE} primitives={[badge('B'), markdownDoc('# Kept')]} omitLeadingDocumentHeading />,
    );
    expect([...container.querySelectorAll('h2')].map((element) => element.textContent)).toEqual(['Kept']);
  });

  it.each<[string, Record<string, unknown>, boolean, [string, string][]]>([
    ['a string title, omitting', { title: 'Doc' }, true, [['H2', 'Doc'], [tag(2), 'Two']]],
    ['a string title, not omitting', { title: 'Doc' }, false, [['H2', 'Doc'], [tag(1), 'Lead'], [tag(2), 'Two']]],
    ['a title that matches the leading heading, omitting', { title: 'Lead' }, true, [['H2', 'Lead'], [tag(2), 'Two']]],
    ['no title, omitting', {}, true, [[tag(2), 'Two']]],
    ['a non-string title, omitting', { title: 7 }, true, [[tag(2), 'Two']]],
  ])("PluginView keeps a document's own title for %s, and leaves out only its leading heading", (_case, extra, omit, expected) => {
    const { container } = render(
      <PluginView foldScope={FOLD_SCOPE} primitives={[{ type: 'document', markdown: '# Lead\n\n## Two', ...extra }]} omitLeadingDocumentHeading={omit} />,
    );
    const shown = [...container.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((element) => [element.tagName, element.textContent]);
    expect(shown).toEqual(expected);
    const titles = screen.queryAllByTestId('section-heading').map((heading) => heading.textContent);
    expect(titles).toEqual(typeof extra.title === 'string' ? [extra.title] : []);
  });

  const handledRejection = () => {
    const rejected = Promise.reject(new Error('<b>ipc</b>'));
    rejected.catch(() => {});
    return rejected;
  };
  it.each<[string, () => PageResult | Promise<PageResult>, string]>([
    ['returns a failure', () => ({ ok: false, kind: 'EXIT', message: 'exit 1', stderr: '' }), PLUGIN_ERROR_TITLES.EXIT],
    ['returns STALE', () => ({ ok: false, kind: 'STALE', message: 'Gone.', stderr: '' }), PLUGIN_ERROR_TITLES.STALE],
    ['rejects', handledRejection, PLUGIN_ERROR_TITLES.SPAWN],
  ])('draws one PageHeader titled from the input, right after the breadcrumb, when openPage %s', async (_case, reply, cardTitle) => {
    renderInputPage(reply());
    await settle();
    const [breadcrumb, header] = region().children;
    expect(breadcrumb!.getAttribute('aria-label')).toBe('Breadcrumb');
    expect(header!.getAttribute('data-testid')).toBe('page-header');
    expect(headers()).toHaveLength(1);
    expect(headings()).toEqual([['H1', 'bug']]);
    expect(screen.getByRole('group', { name: cardTitle })).toBeTruthy();
  });

  it.each<[string, Partial<MockHandlers>, string]>([
    ['returns a failure', { openPage: vi.fn(async () => ({ ok: false, kind: 'EXIT', message: 'exit 1', stderr: '' }) as PageResult) }, PLUGIN_ERROR_TITLES.EXIT],
    ['rejects', { openPage: vi.fn(async () => Promise.reject(new Error('ipc'))) }, PLUGIN_ERROR_TITLES[PAGE_REQUEST_FAILED.kind]],
  ])("keeps the shown result's PageHeader after the breadcrumb when a row's page %s", async (_case, over, cardTitle) => {
    const rowList = { type: 'list', groups: [{ items: [{ title: 'Other row', target: { page: 'other' } }] }] };
    renderInputPage(page([markdownDoc('# Bug walkthrough\n\nIntro.'), rowList]), handlers(over));
    await settle();
    await click(screen.getByRole('button', { name: /^Other row/ }));
    const [breadcrumb, header] = region().children;
    expect(breadcrumb!.getAttribute('aria-label')).toBe('Breadcrumb');
    expect(header!.getAttribute('data-testid')).toBe('page-header');
    expect(headers()).toHaveLength(1);
    // The error card replaces the document, so the title shows once, in the PageHeader.
    expect(headings()).toEqual([['H1', 'Bug walkthrough']]);
    expect(screen.getByRole('group', { name: cardTitle })).toBeTruthy();
  });
});

describe('page status actions', () => {
  // Eight, the schema's limit, with page targets, run targets and preset input mixed.
  const EIGHT: PluginStatusAction[] = [
    { label: 'One', target: { page: 'p1' } },
    { label: 'Two', target: { run: 'ship' } },
    { label: 'Three', target: { page: 'p3' } },
    { label: 'Four', target: { run: 'lint', input: { strict: true } } },
    { label: 'Five', target: { page: 'p5' } },
    { label: 'Six', target: { run: 'ship', input: { env: 'prod' } } },
    { label: 'Seven', target: { page: 'p7' } },
    { label: 'Eight', target: { run: 'lint' } },
  ];
  const LABELS = EIGHT.map((action) => action.label);

  it('draws all 8 actions of a repo.page status in output order, above the primitives', async () => {
    renderRepoPage(status(EIGHT));
    await settle();
    expect(rowLabels()).toEqual(LABELS);
    expect(within(actionRow()).getAllByRole('button').map((button) => button.textContent)).toEqual(LABELS);
    expect(isBefore(actionRow(), screen.getByText('Primitive badge'))).toBe(true);
  });

  it('draws the actions of a nav.page status in output order, above the primitives', async () => {
    renderNavPage(status(EIGHT.slice(0, 3)));
    await settle();
    expect(rowLabels()).toEqual(['One', 'Two', 'Three']);
    expect(isBefore(actionRow(), screen.getByText('Primitive badge'))).toBe(true);
  });

  it.each([
    ['repo', renderRepoPage],
    ['nav', renderNavPage],
  ] as const)('draws no action row on a %s page whose status has no actions key', async (_kind, renderPage) => {
    renderPage(status());
    await settle();
    expect(screen.getByText('Primitive badge')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Page actions' })).toBeNull();
  });

  it('draws a hostile label as text, not markup', async () => {
    renderRepoPage(status([{ label: '<img src=x onerror=alert(1)>', target: { page: 'p1' } }]));
    await settle();
    expect(within(actionRow()).getByRole('button').textContent).toBe('<img src=x onerror=alert(1)>');
    expect(actionRow().querySelector('img')).toBeNull();
  });

  it('opens a page target through openPage with its page id, and a run target through runAction with the repo', async () => {
    const { actionHandlers } = renderRepoPage(status(EIGHT));
    await settle();
    await click(within(actionRow()).getByRole('button', { name: 'Three' }));
    expect(actionHandlers.openPage.mock.calls).toEqual([['p3']]);
    await click(within(actionRow()).getByRole('button', { name: 'Two' }));
    expect(actionHandlers.runAction.mock.calls).toEqual([[{ pluginPath: PLUGIN, actionId: 'ship', repo: REPO, input: {} }]]);
  });

  it("passes a run target's preset input to the button, which sends it as presetInput", async () => {
    const { actionHandlers } = renderRepoPage(status(EIGHT));
    await settle();
    await click(within(actionRow()).getByRole('button', { name: 'Four' }));
    // Preset input opens the dialog, so nothing runs before Run.
    expect(actionHandlers.runAction).not.toHaveBeenCalled();
    await click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Run' }));
    expect(actionHandlers.runAction.mock.calls).toEqual([
      [{ pluginPath: PLUGIN, actionId: 'lint', repo: REPO, input: {}, presetInput: { strict: true } }],
    ]);
  });

  it('runs a nav page run target with no repo', async () => {
    const { actionHandlers } = renderNavPage(status([{ label: 'Go', target: { run: 'ship' } }]));
    await settle();
    await click(within(actionRow()).getByRole('button', { name: 'Go' }));
    expect(actionHandlers.runAction.mock.calls).toEqual([[{ pluginPath: PLUGIN, actionId: 'ship', repo: null, input: {} }]]);
  });

  const THREE: PluginStatusAction[] = [
    { label: 'Details', target: { page: 'detail' } },
    { label: 'Ship', target: { run: 'ship' } },
    { label: 'Lint', target: { run: 'lint' } },
  ];

  it('swaps only the pressed button for the error card when its run request returns STALE, and starts nothing', async () => {
    const stale: RunActionResult = { ok: false, kind: 'STALE', message: 'The action is <b>gone</b>.' };
    const actionHandlers = handlers({ runAction: vi.fn(async () => stale) });
    const { store } = renderRepoPage(status(THREE), actionHandlers);
    await settle();
    await click(within(actionRow()).getByRole('button', { name: 'Ship' }));

    expect(actionHandlers.runAction).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(store.getState().jobs.size).toBe(0);
    expect(rowLabels()).toEqual(['Details', `card:${PLUGIN_ERROR_TITLES.STALE}`, 'Lint']);
    const card = within(actionRow()).getByRole('group', { name: PLUGIN_ERROR_TITLES.STALE });
    expect(within(card).getByText('The action is <b>gone</b>.')).toBeTruthy();
    expect(actionHandlers.openPage).not.toHaveBeenCalled();
  });

  it('swaps only the pressed button for the error card when its page request returns STALE', async () => {
    const stale: PageResult = { ok: false, kind: 'STALE', message: 'No such page.', stderr: '' };
    const actionHandlers = handlers({ openPage: vi.fn(async () => stale) });
    renderRepoPage(status(THREE), actionHandlers);
    await settle();
    await click(within(actionRow()).getByRole('button', { name: 'Details' }));
    expect(rowLabels()).toEqual([`card:${PLUGIN_ERROR_TITLES.STALE}`, 'Ship', 'Lint']);
    expect(screen.getByText('No such page.')).toBeTruthy();
    expect(actionHandlers.runAction).not.toHaveBeenCalled();
  });

  it('keeps a page button when its page request returns another failure, since the page shows that one', async () => {
    const failed: PageResult = { ok: false, kind: 'EXIT', message: 'exit 1', stderr: '' };
    const actionHandlers = handlers({ openPage: vi.fn(async () => failed) });
    renderRepoPage(status(THREE), actionHandlers);
    await settle();
    await click(within(actionRow()).getByRole('button', { name: 'Details' }));
    expect(rowLabels()).toEqual(['Details', 'Ship', 'Lint']);
  });

  it('shows a fixed error card in place of a page button whose request rejects', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const actionHandlers = handlers({ openPage: vi.fn(async () => Promise.reject(new Error('<b>ipc</b>'))) });
    renderRepoPage(status(THREE), actionHandlers);
    await settle();
    await click(within(actionRow()).getByRole('button', { name: 'Details' }));
    expect(rowLabels()).toEqual([`card:${PLUGIN_ERROR_TITLES[PAGE_REQUEST_FAILED.kind]}`, 'Ship', 'Lint']);
    expect(screen.getByText(PAGE_REQUEST_FAILED.message)).toBeTruthy();
    expect(screen.queryByText('<b>ipc</b>')).toBeNull();
  });

  it('asks for a page once when its button is pressed twice before the reply', async () => {
    const actionHandlers = handlers({ openPage: vi.fn(pending) });
    renderRepoPage(status(THREE), actionHandlers);
    await settle();
    const details = within(actionRow()).getByRole('button', { name: 'Details' });
    await act(async () => {
      fireEvent.click(details);
      fireEvent.click(details);
    });
    expect(actionHandlers.openPage).toHaveBeenCalledTimes(1);
  });

  it('shows a STALE card in place of a run target the latest describe no longer declares', async () => {
    renderRepoPage(status(THREE), handlers({ declared: [DECLARED[0]!] }));
    await settle();
    expect(rowLabels()).toEqual(['Details', 'Ship', `card:${PLUGIN_ERROR_TITLES.STALE}`]);
    expect(screen.getByText(ACTION_NOT_DECLARED.message)).toBeTruthy();
  });
});

describe('the repo page tab panel', () => {
  // No primitive below holds the page title or the repo's name or path.
  const PRIMITIVES = [
    { type: 'badge', label: 'Primitive badge', tone: 'neutral' },
    { type: 'list', title: 'Tasks', groups: [{ title: 'Open', items: [{ title: 'Row' }] }] },
    { type: 'document', title: 'Guide', markdown: '# One\n\n### Three' },
  ];
  const withPrimitives = (actions?: PluginStatusAction[]): PageResult =>
    ({ ok: true, value: { protocolVersion: 1, primitives: PRIMITIVES, ...(actions === undefined ? {} : { actions }) } }) as PageResult;

  it('names its section by the page title', async () => {
    renderRepoPage(withPrimitives());
    await settle();
    const region = screen.getByRole('region');
    expect(region.tagName).toBe('SECTION');
    expect(region.getAttribute('aria-label')).toBe('Overview');
    expect(region.hasAttribute('aria-labelledby')).toBe(false);
  });

  it('draws no heading of its own and no page title or repo name text, while the primitives keep theirs', async () => {
    renderRepoPage(withPrimitives([{ label: 'Details', target: { page: 'detail' } }]));
    await settle();
    const region = screen.getByRole('region');
    // Each heading belongs to a SectionHeading or to the document content.
    const headings = [...region.querySelectorAll('h1, h2, h3, h4, h5, h6')];
    expect(headings.map((heading) => heading.textContent)).toEqual(['Tasks', 'Guide', 'One', 'Three']);
    const sectionHeadings = screen.getAllByTestId('section-heading');
    const documentContent = sectionHeadings[1]!.nextElementSibling!;
    for (const heading of headings) {
      expect(sectionHeadings.includes(heading as HTMLElement) || documentContent.contains(heading)).toBe(true);
    }
    expect(pageTexts().filter((text) => ['Overview', 'app', REPO].includes(text))).toEqual([]);
    expect(region.textContent).not.toContain('Overview');
    expect(region.querySelector(`[title="${REPO}"]`)).toBeNull();
  });
});

describe('page action button looks', () => {
  const THREE: PluginStatusAction[] = [
    { label: 'Details', target: { page: 'detail' } },
    { label: 'Ship', target: { run: 'ship' } },
    { label: 'Lint', target: { page: 'lint' } },
  ];
  const primaries = () => document.querySelectorAll('[data-variant="primary"]');

  it.each([
    ['repo', renderRepoPage],
    ['nav', renderNavPage],
    ['input', renderInputPage],
  ] as const)('draws the first of three actions on a %s page as primary and the others as secondary', async (_kind, renderPage) => {
    renderPage(status(THREE));
    await settle();
    const buttons = within(actionRow()).getAllByRole('button');
    expect(buttons.map((button) => button.dataset.variant)).toEqual(['primary', 'secondary', 'secondary']);
    expect(buttons.map(lookOf)).toEqual(['primary', 'secondary', 'secondary']);
    expect(primaries()).toHaveLength(1);
  });

  // Every way the first action's place can end up holding an error card.
  it.each<[string, Partial<MockHandlers>, string]>([
    ['its page request returns STALE', { openPage: vi.fn(async () => ({ ok: false, kind: 'STALE', message: 'Gone.', stderr: '' }) as PageResult) }, 'press'],
    ['its page request rejects', { openPage: vi.fn(async () => Promise.reject(new Error('ipc'))) }, 'press'],
    ['its run request returns STALE', { runAction: vi.fn(async (): Promise<RunActionResult> => ({ ok: false, kind: 'STALE', message: 'Gone.' })) }, 'press'],
    ['its run target is no longer declared', { declared: [DECLARED[0]!] }, 'none'],
  ])('draws no primary button once an error card replaces the first action because %s', async (_case, over, press) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const first: PluginStatusAction = 'runAction' in over || 'declared' in over ? { label: 'Lint now', target: { run: 'lint' } } : THREE[0]!;
    renderRepoPage(status([first, ...THREE.slice(1)]), handlers(over));
    await settle();
    if (press === 'press') {
      expect(primaries()).toHaveLength(1);
      await click(within(actionRow()).getAllByRole('button')[0]!);
    }
    expect(rowLabels()[0]).toMatch(/^card:/);
    expect(primaries()).toHaveLength(0);
    expect(within(actionRow()).getAllByRole('button').map((button) => button.dataset.variant)).toEqual(['secondary', 'secondary']);
  });

  it('draws a run target first in the row as primary, and its Open control too while its job runs', async () => {
    const reply = started();
    if (!reply.ok) throw new Error('started() always succeeds');
    const store = createJobsStore(null, jobsLoaded(initialJobsState, [reply.job]));
    render(
      <JobsStoreProvider value={store}>
        <PluginRepoPage
          openPage={vi.fn().mockResolvedValue(status([{ label: 'Ship', target: { run: 'ship' } }, ...THREE]))}
          pluginPath={PLUGIN}
          pageId="overview"
          repoRealpath={REPO}
          title="Overview"
          actionHandlers={handlers()}
        />
      </JobsStoreProvider>,
    );
    await settle();
    const buttons = within(actionRow()).getAllByRole('button');
    expect(buttons.map((button) => [button.textContent, button.dataset.variant, lookOf(button)])).toEqual([
      ['Open', 'primary', 'primary'],
      ['Details', 'secondary', 'secondary'],
      ['Open', 'secondary', 'secondary'],
      ['Lint', 'secondary', 'secondary'],
    ]);
    expect(primaries()).toHaveLength(1);
  });

  it.each<[string, PluginStatusAction[] | undefined, number]>([
    ['one action', [THREE[0]!], 1],
    ['eight actions', Array.from({ length: 8 }, (_, index) => ({ label: `Action ${index}`, target: { page: `p${index}` } })), 1],
    ['no actions key', undefined, 0],
    ['an empty actions list', [], 0],
  ])('draws the right number of primary buttons for a page status with %s', async (_case, actions, count) => {
    renderRepoPage(status(actions));
    await settle();
    expect(primaries()).toHaveLength(count);
  });

  it('draws an action label and a stat value of <b>x</b> as literal text with no b element', async () => {
    const reply = {
      ok: true,
      value: {
        protocolVersion: 0,
        actions: [{ label: '<b>x</b>', target: { page: 'p1' } }],
        primitives: [{ type: 'stats', items: [{ label: 'Label', value: '<b>x</b>' }] }],
      },
    } as PageResult;
    renderRepoPage(reply);
    await settle();
    expect(within(actionRow()).getByRole('button').textContent).toBe('<b>x</b>');
    expect(screen.getByRole('definition').textContent).toBe('<b>x</b>');
    expect(screen.getByRole('region').querySelector('b')).toBeNull();
  });

  // A value wraps in full, so it has no tooltip to repeat it.
  it.each<[string | number, string]>([
    ['a value that runs well past a narrow column', 'a value that runs well past a narrow column'],
    [42, '42'],
    [0, '0'],
  ])('draws the stat value %j as the text %j with no title attribute', (value, text) => {
    render(<PluginView foldScope={FOLD_SCOPE} primitives={[{ type: 'stats', items: [{ label: 'Label', value }] }]} />);
    expect(screen.getByRole('definition').hasAttribute('title')).toBe(false);
    expect(screen.getByRole('definition').textContent).toBe(text);
  });
});

describe("a finished job's page", () => {
  const NEXT_STEPS: PluginStatusAction[] = [
    { label: 'See detail', target: { page: 'detail' } },
    { label: 'Ship again', target: { run: 'ship' } },
  ];

  it.each([
    ['done', 'Done'],
    ['failed', 'Failed'],
    ['cancelled', 'Cancelled'],
  ] as const)('draws a %s job as its outcome, then its summary, then the done event next steps', async (outcome, shown) => {
    const reply = started('job-1');
    if (!reply.ok) throw new Error('started() always succeeds');
    const job = { ...reply.job, state: outcome, outcome, summary: `The job ${outcome}.` };
    const done = { seq: 1, time: '2026-12-01T00:00:01.000Z', jobId: 'job-1', kind: 'done' as const, outcome, summary: job.summary, nextSteps: NEXT_STEPS };
    const store = createJobsStore(null, applyPush(jobsLoaded(initialJobsState, [job]), { type: 'events', key: job, events: [done], state: outcome }));
    render(
      <JobsStoreProvider value={store}>
        <JobThreadPage
          pluginPath={PLUGIN}
          jobId="job-1"
          actions={DECLARED}
          needsReview={false}
          jobs={{
            openJob: pending,
            markJobOpened: async () => 'OK',
            answer: pending,
            cancel: pending,
            runAction: pending,
          }}
          openLink={pending}
          onOpenJob={vi.fn()}
          openPage={pending}
          origin="repos"
          repoName={() => 'app'}
          onOpenRepos={vi.fn()}
          onOpenJobs={vi.fn()}
          onOpenRepo={vi.fn()}
        />
      </JobsStoreProvider>,
    );
    await settle();
    const result = screen.getByRole('region', { name: 'Result' });
    const outcomeText = within(result).getByText(shown);
    const summaryText = within(result).getByText(`The job ${outcome}.`);
    const steps = within(result).getByRole('group', { name: 'Next steps' });
    expect(within(steps).getAllByRole('button').map((button) => button.textContent)).toEqual(['See detail', 'Ship again']);
    // Next steps have no main action, so every one draws as secondary.
    expect(within(steps).getAllByRole('button').map((button) => button.dataset.variant)).toEqual(['secondary', 'secondary']);
    expect(within(steps).getAllByRole('button').map(lookOf)).toEqual(['secondary', 'secondary']);
    expect(isBefore(outcomeText, summaryText)).toBe(true);
    expect(isBefore(summaryText, steps)).toBe(true);
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
  });
});

describe('App page action wiring', () => {
  const NAV: EnabledPlugin = {
    path: PLUGIN,
    contributions: [
      { kind: 'nav.page', id: 'board', title: 'Board', view: 'board' },
      { kind: 'nav.page', id: 'other', title: 'Other board', view: 'other' },
      { kind: 'repo.card', id: 'card', view: 'card' },
      { kind: 'repo.page', id: 'detail', title: 'Detail', view: 'detail' },
    ],
    actions: [
      { id: 'sync', label: 'Sync all', scope: 'none' },
      { id: 'ship', label: 'Ship', scope: 'repo' },
    ],
  };

  /**
   * Replies by `pageId`, `pageId@repo`, then `?` and the input's JSON when the
   * call has input, used in order. An `Error` rejects, a promise answers when
   * it settles, and past the end the call never answers.
   */
  async function renderApp(
    pages: Record<string, (PageResult | Error | Promise<PageResult>)[]>,
    options: { plugin?: EnabledPlugin; cachedPage?: PluginsApi['cachedPage']; openLink?: PluginsApi['openLink'] } = {},
  ) {
    const replies = new Map(Object.entries(pages).map(([key, list]) => [key, [...list]]));
    const openPage = vi.fn<PluginsApi['openPage']>(async (_path, pageId, repo, input) => {
      const key = `${pageId}${repo === undefined ? '' : `@${repo}`}${input === undefined ? '' : `?${JSON.stringify(input)}`}`;
      const reply = replies.get(key)?.shift();
      if (reply instanceof Error) throw reply;
      return reply ?? pending();
    });
    const cachedPage = vi.fn<PluginsApi['cachedPage']>(options.cachedPage ?? (async () => ({ entry: null })));
    let back: () => void = () => {};
    const runAction = vi.fn<RepoDashboardApi['jobs']['runAction']>(async () => started());
    let send: (event: ScanEvent) => void = () => {};
    const plugins: Partial<PluginsApi> = {
      list: async () => [],
      summaries: async () => [],
      openPage,
      cachedPage,
      onCardResult: () => () => {},
      ...(options.openLink === undefined ? {} : { openLink: options.openLink }),
    };
    const jobs: Partial<RepoDashboardApi['jobs']> = {
      runAction,
      listJobs: async () => [],
      setVisibleJobs: async () => {},
      onJobUpdate: () => () => {},
      openJob: pending,
    };
    const answers: Partial<RepoDashboardApi> = {
      onScanEvent: (listener) => {
        send = listener;
        return () => {};
      },
      onHostCounts: () => () => {},
      startScan: () => {},
      getShowHostCounts: async () => false,
      listGroups: async () => ({ groups: [], members: [] }),
      getFoldedSections: async () => [],
      getListPrefs: async () => ({ sort: 'name', filter: 'all', typeFilter: [] }),
      updateListPrefs: async () => ({ sort: 'name', filter: 'all', typeFilter: [] }),
      onNavigateBack: (listener) => {
        back = listener;
        return () => {};
      },
      plugins: new Proxy(plugins as PluginsApi, { get: (target, name) => Reflect.get(target, name) ?? pending }),
      jobs: jobs as RepoDashboardApi['jobs'],
    };
    const api = new Proxy({} as RepoDashboardApi, { get: (_target, name) => Reflect.get(answers, name) ?? pending });
    const store = createPluginStore();
    store.setContributions([options.plugin ?? NAV]);
    render(<App api={api} plugins={store} />);
    await act(async () => {
      send({ type: 'scanStarted', roots: ['/code'], scanId: 1 });
      send({ type: 'repoFound', id: REPO, name: 'app', path: REPO, realpath: REPO, displayPath: REPO, maybeWorktree: false });
      send({
        type: 'repoDetails',
        scanId: 1,
        id: REPO,
        details: {
          head: { kind: 'branch', name: 'main' },
          changes: { staged: 0, modified: 0, untracked: 0 },
          upstream: null,
          lastCommit: null,
          remoteUrl: null,
          webPageUrl: null,
          normalizedRemoteUrl: null,
          worktrees: [],
          projectTypes: [],
        },
      });
      send({ type: 'scanFinished' });
    });
    await settle();
    /** Sends one back swipe or `browser-backward` command from main. */
    const navigateBack = () => act(async () => back());
    return { openPage, cachedPage, runAction, store, navigateBack };
  }

  const pageNav = () => within(screen.getByRole('navigation', { name: 'Plugin pages' }));
  // The shown repo page tab for the Detail page, named by its `aria-label`. A hidden one doesn't count.
  const detailTab = () => screen.getByRole('region', { name: 'Detail' });
  // The shown nav page's PageHeader title. The app header has an h1 of its own.
  const heading = () =>
    screen.getAllByRole('heading', { level: 1 }).find((element) => element.getAttribute('data-testid') === 'page-header-title')
      ?.textContent;

  it('keeps a STALE page action in place, opens another page with one request, and opens the job a run action starts', async () => {
    const boardStatus = status([
      { label: 'Gone', target: { page: 'other' } },
      { label: 'Other', target: { page: 'other' } },
      { label: 'Sync', target: { run: 'sync' } },
    ]);
    const { openPage, runAction } = await renderApp({
      board: [boardStatus, boardStatus],
      other: [
        { ok: false, kind: 'STALE', message: 'Re-described.', stderr: '' },
        status([{ label: 'Back to board', target: { page: 'board' } }]),
      ],
    });
    await click(pageNav().getByRole('button', { name: 'Board' }));
    expect(openPage.mock.calls).toEqual([[PLUGIN, 'board']]);

    await click(within(actionRow()).getByRole('button', { name: 'Gone' }));
    expect(heading()).toBe('Board');
    expect(rowLabels()).toEqual([`card:${PLUGIN_ERROR_TITLES.STALE}`, 'Other', 'Sync']);

    await click(within(actionRow()).getByRole('button', { name: 'Other' }));
    expect(heading()).toBe('Other board');
    expect(rowLabels()).toEqual(['Back to board']);
    // The page reuses the reply its button asked for.
    expect(openPage.mock.calls).toEqual([
      [PLUGIN, 'board'],
      [PLUGIN, 'other'],
      [PLUGIN, 'other'],
    ]);

    // The reply is used once, so Refresh asks main again.
    await click(within(screen.getByRole('toolbar', { name: 'Plugin page' })).getByRole('button', { name: 'Refresh' }));
    expect(openPage.mock.calls.at(-1)).toEqual([PLUGIN, 'other']);
    expect(openPage).toHaveBeenCalledTimes(4);

    await click(pageNav().getByRole('button', { name: 'Board' }));
    await click(within(actionRow()).getByRole('button', { name: 'Sync' }));
    expect(runAction.mock.calls).toEqual([[{ pluginPath: PLUGIN, actionId: 'sync', repo: null, input: {} }]]);
    // The job page replaces the board. It is titled from the reply's record, which `started` gives the ship action.
    expect(screen.getByRole('heading', { level: 1, name: 'Ship' })).toBeTruthy();
    expect(screen.getByTestId('job-main')).toBeTruthy();
    expect(screen.queryByRole('toolbar', { name: 'Plugin page' })).toBeNull();
  });

  it('opens the page with a fixed error card when its request rejects', async () => {
    const { openPage } = await renderApp({
      board: [status([{ label: 'Other', target: { page: 'other' } }])],
      other: [new Error('<b>ipc</b>')],
    });
    await click(pageNav().getByRole('button', { name: 'Board' }));
    await click(within(actionRow()).getByRole('button', { name: 'Other' }));
    expect(heading()).toBe('Other board');
    expect(screen.getByText(PAGE_UNREACHABLE_MESSAGE)).toBeTruthy();
    expect(screen.queryByText('<b>ipc</b>')).toBeNull();
    expect(openPage).toHaveBeenCalledTimes(2);
  });

  it('opens the page with the error card when its request returns a failure other than STALE, asking main once', async () => {
    const { openPage } = await renderApp({
      board: [status([{ label: 'Other', target: { page: 'other' } }])],
      other: [{ ok: false, kind: 'EXIT', message: 'The plugin exited with code 3.', stderr: '' }],
    });
    await click(pageNav().getByRole('button', { name: 'Board' }));
    await click(within(actionRow()).getByRole('button', { name: 'Other' }));
    expect(heading()).toBe('Other board');
    const card = screen.getByRole('group', { name: PLUGIN_ERROR_TITLES.EXIT });
    expect(within(card).getByText('The plugin exited with code 3.')).toBeTruthy();
    expect(openPage.mock.calls).toEqual([
      [PLUGIN, 'board'],
      [PLUGIN, 'other'],
    ]);
  });

  const viewTab = (name: string) => within(screen.getByRole('navigation', { name: 'Views' })).getByRole('button', { name });
  it.each([
    {
      move: 'the Repos tab',
      press: () => click(viewTab('Repos')),
      shown: () => expect(viewTab('Repos').getAttribute('aria-current')).toBe('page'),
    },
    {
      move: "the page's own nav entry",
      press: () => click(pageNav().getByRole('button', { name: 'Board' })),
      shown: () => expect(heading()).toBe('Board'),
    },
    {
      move: 'another page action',
      press: () => click(within(actionRow()).getByRole('button', { name: 'Board again' })),
      shown: () => expect(rowLabels()).toEqual(['Fresh']),
    },
  ])("doesn't open the page when its reply arrives after the user pressed $move", async ({ press, shown }) => {
    let answer: (reply: PageResult) => void = () => {};
    const late = new Promise<PageResult>((resolve) => (answer = resolve));
    const { openPage } = await renderApp({
      board: [
        status([
          { label: 'Other', target: { page: 'other' } },
          { label: 'Board again', target: { page: 'board' } },
        ]),
        status([{ label: 'Fresh', target: { page: 'other' } }]),
      ],
      other: [late],
    });
    await click(pageNav().getByRole('button', { name: 'Board' }));
    await click(within(actionRow()).getByRole('button', { name: 'Other' }));
    await press();
    shown();
    const calls = openPage.mock.calls.length;

    await act(async () => answer(status([{ label: 'Late', target: { page: 'board' } }])));
    shown();
    expect(screen.queryByRole('heading', { name: 'Other board' })).toBeNull();
    expect(screen.queryByText('Late')).toBeNull();
    expect(openPage).toHaveBeenCalledTimes(calls);
  });

  it("opens a repo page action's repo.page with the page's repo, even when it is the page already shown", async () => {
    const { openPage, store } = await renderApp({
      [`detail@${REPO}`]: [
        status([{ label: 'Self', target: { page: 'detail' } }]),
        status([{ label: 'Again', target: { page: 'detail' } }]),
      ],
    });
    act(() =>
      store.applyResult({
        scanId: 1,
        pluginPath: PLUGIN,
        viewId: 'card',
        repoRealpath: REPO,
        result: { ok: true, value: { protocolVersion: 0, primitives: [], actions: [{ label: 'Open detail', target: { page: 'detail' } }] } },
      }),
    );
    await click(within(screen.getByTestId('plugin-card-slot')).getByRole('button', { name: 'Open detail' }));
    expect(detailTab()).toBeTruthy();

    // A page that opens itself mounts again and shows the new reply.
    await click(within(actionRow()).getByRole('button', { name: 'Self' }));
    expect(rowLabels()).toEqual(['Again']);
    expect(openPage.mock.calls).toEqual([
      [PLUGIN, 'detail', REPO],
      [PLUGIN, 'detail', REPO],
    ]);
  });

  it('opens a nav.page target from a repo page with no repo', async () => {
    const { openPage, store } = await renderApp({
      [`detail@${REPO}`]: [status([{ label: 'Board', target: { page: 'board' } }])],
      board: [status()],
    });
    act(() =>
      store.applyResult({
        scanId: 1,
        pluginPath: PLUGIN,
        viewId: 'card',
        repoRealpath: REPO,
        result: { ok: true, value: { protocolVersion: 0, primitives: [], actions: [{ label: 'Open detail', target: { page: 'detail' } }] } },
      }),
    );
    await click(within(screen.getByTestId('plugin-card-slot')).getByRole('button', { name: 'Open detail' }));
    await click(within(actionRow()).getByRole('button', { name: 'Board' }));
    expect(heading()).toBe('Board');
    expect(openPage.mock.calls).toEqual([
      [PLUGIN, 'detail', REPO],
      [PLUGIN, 'board'],
    ]);
  });

  it('answers STALE without asking main for a page the plugin no longer declares, or a repo.page from a nav page', async () => {
    const { openPage } = await renderApp({
      board: [
        status([
          { label: 'Missing', target: { page: 'nowhere' } },
          { label: 'Detail', target: { page: 'detail' } },
        ]),
      ],
    });
    await click(pageNav().getByRole('button', { name: 'Board' }));
    await click(within(actionRow()).getByRole('button', { name: 'Missing' }));
    await click(within(actionRow()).getByRole('button', { name: 'Detail' }));
    expect(rowLabels()).toEqual([`card:${PLUGIN_ERROR_TITLES.STALE}`, `card:${PLUGIN_ERROR_TITLES.STALE}`]);
    expect(screen.getByText("The plugin's latest describe declares no such page.")).toBeTruthy();
    expect(screen.getByText('This page shows one repo, and the action that opens it has none.')).toBeTruthy();
    expect(openPage.mock.calls).toEqual([[PLUGIN, 'board']]);
  });

  describe('a page opened with input', () => {
    const INPUT_PLUGIN: EnabledPlugin = {
      ...NAV,
      contributions: [
        ...NAV.contributions,
        { kind: 'nav.page', id: 'find', title: 'Find', view: 'find-view' },
        { kind: 'repo.page', id: 'task', title: 'Task', view: 'task-view' },
      ],
    };
    const BUG = { q: 'bug' };
    const BUG_KEY = `find?${JSON.stringify(BUG)}`;

    const result = (primitives: unknown[], actions?: PluginStatusAction[]): PageResult =>
      ({
        ok: true,
        value: { protocolVersion: 1, primitives, ...(actions === undefined ? {} : { actions }) },
      }) as PageResult;
    const badge = (label: string) => ({ type: 'badge', label, tone: 'neutral' });
    const rows = (...items: { title: string; target: { page: string; input?: Record<string, string> } }[]) => ({
      type: 'list',
      groups: [{ items }],
    });
    const BOARD = result([rows({ title: 'Bug row', target: { page: 'find', input: BUG } })]);

    function deferred<T>() {
      let resolve: (value: T) => void = () => {};
      const promise = new Promise<T>((done) => (resolve = done));
      return { promise, resolve };
    }

    /** The shown breadcrumb's parts, in order: each earlier part's button text, then the title. */
    const crumbs = () => {
      const trail = screen.getByRole('navigation', { name: 'Breadcrumb' });
      return [...trail.querySelectorAll('button, [aria-current="page"]')].map((part) => part.textContent);
    };
    const crumb = (name: string) => within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('button', { name });
    const noBack = () => {
      expect(screen.queryByRole('button', { name: /back/i })).toBeNull();
      expect(screen.queryByRole('link', { name: /back/i })).toBeNull();
    };

    async function openBoard(pages: Record<string, (PageResult | Error | Promise<PageResult>)[]>, cachedPage?: PluginsApi['cachedPage']) {
      const app = await renderApp({ board: [BOARD], ...pages }, { plugin: INPUT_PLUGIN, ...(cachedPage === undefined ? {} : { cachedPage }) });
      await click(pageNav().getByRole('button', { name: 'Board' }));
      return app;
    }

    async function openDetail(pages: Record<string, (PageResult | Error | Promise<PageResult>)[]>) {
      const app = await renderApp(pages, { plugin: INPUT_PLUGIN });
      act(() =>
        app.store.applyResult({
          scanId: 1,
          pluginPath: PLUGIN,
          viewId: 'card',
          repoRealpath: REPO,
          result: { ok: true, value: { protocolVersion: 0, primitives: [], actions: [{ label: 'Open detail', target: { page: 'detail' } }] } },
        }),
      );
      await click(within(screen.getByTestId('plugin-card-slot')).getByRole('button', { name: 'Open detail' }));
      return app;
    }

    it("pushes one entry for a list row's page input, asks the cache and then main with the input, and draws no Back control", async () => {
      const { openPage, cachedPage, navigateBack } = await openBoard({ [BUG_KEY]: [result([badge('Bug 12')])] });
      await click(screen.getByRole('button', { name: 'Bug row' }));

      expect(cachedPage.mock.calls).toEqual([[{ pluginPath: PLUGIN, pageId: 'find', input: BUG }]]);
      expect(openPage.mock.calls).toEqual([
        [PLUGIN, 'board'],
        [PLUGIN, 'find', undefined, BUG],
      ]);
      expect(screen.queryByRole('toolbar', { name: 'Plugin page' })).toBeNull();
      expect(crumbs()).toEqual(['Board', 'Bug 12']);
      expect(screen.getByRole('region', { name: 'Bug 12' })).toBeTruthy();
      noBack();

      // One back leaves the page for the board, which kept its result, so exactly one entry was pushed.
      await navigateBack();
      expect(heading()).toBe('Board');
      expect(screen.getByRole('button', { name: 'Bug row' })).toBeTruthy();
      expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
      expect(openPage).toHaveBeenCalledTimes(2);
    });

    const doc = (text: string) => ({ type: 'document', markdown: `# ${text}\n\nSee [${text} link](https://example.com/${text.length}).` });

    it('draws a document on a nav page and on the input page a row opens, and sends their link clicks to openLink', async () => {
      const openLink = vi.fn<PluginsApi['openLink']>(async () => ({ ok: true }));
      await renderApp(
        {
          board: [result([doc('Board doc'), rows({ title: 'Bug row', target: { page: 'find', input: BUG } })])],
          [BUG_KEY]: [result([doc('Bug walkthrough')])],
        },
        { plugin: INPUT_PLUGIN, openLink },
      );
      await click(pageNav().getByRole('button', { name: 'Board' }));
      expect(screen.getByRole('heading', { level: 2, name: 'Board doc' })).toBeTruthy();
      await click(screen.getByRole('link', { name: 'Board doc link' }));
      expect(openLink.mock.calls).toEqual([['https://example.com/9']]);

      await click(screen.getByRole('button', { name: 'Bug row' }));
      const inputPage = screen.getByRole('region', { name: 'Bug walkthrough' });
      // The page header shows the document's heading, so the document leaves it out.
      expect(within(inputPage).getByTestId('page-header-title').textContent).toBe('Bug walkthrough');
      expect(within(inputPage).queryByRole('heading', { level: 2 })).toBeNull();
      await click(within(inputPage).getByRole('link', { name: 'Bug walkthrough link' }));
      expect(openLink.mock.calls).toEqual([['https://example.com/9'], ['https://example.com/15']]);
    });

    it("draws a document on a repo page tab and sends its link clicks to openLink", async () => {
      const openLink = vi.fn<PluginsApi['openLink']>(async () => ({ ok: true }));
      const { store } = await renderApp({ [`detail@${REPO}`]: [result([doc('Detail doc')])] }, { plugin: INPUT_PLUGIN, openLink });
      act(() =>
        store.applyResult({
          scanId: 1,
          pluginPath: PLUGIN,
          viewId: 'card',
          repoRealpath: REPO,
          result: { ok: true, value: { protocolVersion: 0, primitives: [], actions: [{ label: 'Open detail', target: { page: 'detail' } }] } },
        }),
      );
      await click(within(screen.getByTestId('plugin-card-slot')).getByRole('button', { name: 'Open detail' }));
      expect(screen.getByRole('heading', { level: 2, name: 'Detail doc' })).toBeTruthy();
      await click(screen.getByRole('link', { name: 'Detail doc link' }));
      expect(openLink.mock.calls).toEqual([['https://example.com/10']]);
    });

    it("opens a repo page action's page input under Repos, the repo and the page it came from, and each crumb returns to its view", async () => {
      const detail = result([badge('Detail badge')], [{ label: 'Open task', target: { page: 'task', input: { task: 't-1' } } }]);
      const taskKey = `task@${REPO}?${JSON.stringify({ task: 't-1' })}`;
      const { openPage, cachedPage } = await openDetail({
        [`detail@${REPO}`]: [detail, detail],
        [taskKey]: [result([{ type: 'document', markdown: '# Task <b>one</b>' }]), result([]), result([])],
      });

      await click(within(actionRow()).getByRole('button', { name: 'Open task' }));
      expect(cachedPage.mock.calls).toEqual([[{ pluginPath: PLUGIN, pageId: 'task', repoRealpath: REPO, input: { task: 't-1' } }]]);
      expect(openPage.mock.calls.at(-1)).toEqual([PLUGIN, 'task', REPO, { task: 't-1' }]);
      expect(crumbs()).toEqual(['Repos', 'app', 'Detail', 'Task <b>one</b>']);
      expect(screen.getByRole('navigation', { name: 'Breadcrumb' }).querySelector('b')).toBeNull();
      // The repo page stays mounted but hidden, so going back shows it as it was.
      expect(screen.getByText('Detail badge').closest('[hidden]')).not.toBeNull();
      noBack();

      await click(crumb('Detail'));
      expect(detailTab()).toBeTruthy();
      expect(screen.getByText('Detail badge')).toBeTruthy();
      expect(crumbs()).toEqual(['Repos', 'app']);

      // An empty result has no title of its own, so the title is the input's value.
      await click(within(actionRow()).getByRole('button', { name: 'Open task' }));
      expect(crumbs()).toEqual(['Repos', 'app', 'Detail', 't-1']);
      await click(crumb('app'));
      expect(screen.getByRole('tab', { name: 'Detail' }).getAttribute('aria-selected')).toBe('true');
      expect(screen.getByRole('region', { name: 'Repo app' }).querySelector('[data-testid="page-header-title"]')?.textContent).toBe('app');

      await click(within(actionRow()).getByRole('button', { name: 'Open task' }));
      await click(crumb('Repos'));
      expect(viewTab('Repos').getAttribute('aria-current')).toBe('page');
      expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
    });

    it('draws no EmptyState and no text of its own in the repo page tab panel for a result with no primitives and no actions', async () => {
      await openDetail({ [`detail@${REPO}`]: [result([])] });
      const panel = screen.getByRole('tabpanel');
      expect(within(panel).queryByTestId('empty-state')).toBeNull();
      expect(within(panel).queryByRole('group', { name: 'Page actions' })).toBeNull();
      // Only the empty PluginView wrapper is left.
      const tab = within(panel).getByRole('region', { name: 'Detail' });
      expect([...tab.querySelectorAll('*')].map((element) => [element.tagName, element.childNodes.length])).toEqual([['DIV', 0]]);
      expect(panel.textContent).toBe('');
    });

    it("draws no heading, title or repo name of the tab panel's own, beside the repo page PageHeader that shows them", async () => {
      await openDetail({ [`detail@${REPO}`]: [result([badge('Badge text'), { type: 'list', title: 'Tasks', groups: [{ items: [{ title: 'Row' }] }] }])] });
      const panel = screen.getByRole('tabpanel');
      const tab = within(panel).getByRole('region', { name: 'Detail' });
      // The list's SectionHeading is a primitive's own, so it is the only heading.
      expect([...tab.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((element) => element.textContent)).toEqual(['Tasks']);
      expect(within(tab).queryByText('Detail')).toBeNull();
      expect(within(tab).queryByText('app')).toBeNull();
      expect(screen.getByRole('region', { name: 'Repo app' }).querySelector('[data-testid="page-header-title"]')?.textContent).toBe('app');
    });

    it('goes back from a repo page input page to the repo page on Cmd+[, and does nothing more on a second press', async () => {
      const detail = result([], [{ label: 'Open task', target: { page: 'task', input: { task: 't-1' } } }]);
      await openDetail({ [`detail@${REPO}`]: [detail], [`task@${REPO}?${JSON.stringify({ task: 't-1' })}`]: [result([badge('T1')])] });
      await click(within(actionRow()).getByRole('button', { name: 'Open task' }));
      expect(crumbs()).toEqual(['Repos', 'app', 'Detail', 'T1']);

      const cmdBracket = () => act(async () => void fireEvent.keyDown(window, { key: '[', metaKey: true }));
      await cmdBracket();
      expect(detailTab()).toBeTruthy();
      expect(crumbs()).toEqual(['Repos', 'app']);
      await cmdBracket();
      expect(detailTab()).toBeTruthy();
    });

    it('shows the cached result with its age at once, asks main only after the cache answers, then swaps in the reply without touching the earlier crumbs', async () => {
      const cache = deferred<PluginCachedPageResult>();
      const fresh = deferred<PageResult>();
      const { openPage } = await openBoard({ [BUG_KEY]: [fresh.promise] }, () => cache.promise);
      await click(screen.getByRole('button', { name: 'Bug row' }));

      expect(openPage).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('status', { name: 'Loading page' })).toBeTruthy();
      expect(crumbs()).toEqual(['Board', 'bug']);
      const boardCrumb = crumb('Board');

      const cachedAt = Date.now() - 3 * 60 * 60 * 1000;
      const cachedResult = result([badge('Old bug')]) as PageInputCacheEntry['result'];
      await act(async () => cache.resolve({ entry: { result: cachedResult, cachedAt, hashes: { command: 'c1' }, inputKeys: ['q'] } }));
      // The badge, and the title taken from it in the breadcrumb and the page header.
      expect(screen.getAllByText('Old bug')).toHaveLength(3);
      expect(screen.getByTestId('plugin-page-age').textContent).toBe('Cached 3 hours ago');
      expect(screen.queryByRole('status', { name: 'Loading page' })).toBeNull();
      expect(crumbs()).toEqual(['Board', 'Old bug']);
      expect(openPage.mock.calls.at(-1)).toEqual([PLUGIN, 'find', undefined, BUG]);

      await act(async () => fresh.resolve(result([badge('New bug')])));
      expect(screen.getAllByText('New bug')).toHaveLength(3);
      expect(screen.queryByText('Old bug')).toBeNull();
      expect(screen.queryByTestId('plugin-page-age')).toBeNull();
      expect(crumbs()).toEqual(['Board', 'New bug']);
      expect(crumb('Board')).toBe(boardCrumb);
      expect(openPage).toHaveBeenCalledTimes(2);
    });

    it('shows the size-reserving placeholder, and no primitive, until main answers when nothing is cached', async () => {
      const fresh = deferred<PageResult>();
      await openBoard({ [BUG_KEY]: [fresh.promise] });
      await click(screen.getByRole('button', { name: 'Bug row' }));
      const placeholder = screen.getByTestId('plugin-page-placeholder');
      expect(placeholder.getAttribute('role')).toBe('status');
      expect(screen.queryByTestId('plugin-page-age')).toBeNull();
      // The breadcrumb, then the page header with the same title.
      expect(screen.getByRole('region', { name: 'bug' }).textContent).toBe('Board›bugbug');

      await act(async () => fresh.resolve(result([badge('Bug 12')])));
      expect(screen.queryByTestId('plugin-page-placeholder')).toBeNull();
      expect(screen.getByRole('region', { name: 'Bug 12' }).querySelector('[data-tone]')?.textContent).toBe('Bug 12');
    });

    it('shows PluginErrorCard in place of the cached page when main answers STALE', async () => {
      const cachedResult = result([badge('Old bug')]) as PageInputCacheEntry['result'];
      await openBoard(
        { [BUG_KEY]: [{ ok: false, kind: 'STALE', message: 'The page no longer takes q.', stderr: '' }] },
        async () => ({ entry: { result: cachedResult, cachedAt: Date.now(), hashes: { command: 'c1' }, inputKeys: ['q'] } }),
      );
      await click(screen.getByRole('button', { name: 'Bug row' }));
      const card = screen.getByRole('group', { name: PLUGIN_ERROR_TITLES.STALE });
      expect(within(card).getByText('The page no longer takes q.')).toBeTruthy();
      expect(screen.queryByText('Old bug')).toBeNull();
      expect(screen.queryByTestId('plugin-page-age')).toBeNull();
      expect(crumbs()).toEqual(['Board', 'bug']);
    });

    it('still asks main when the cache call rejects, and shows the fixed error card when main rejects', async () => {
      const { openPage } = await openBoard({ [BUG_KEY]: [new Error('<b>ipc</b>')] }, async () => Promise.reject(new Error('no cache')));
      await click(screen.getByRole('button', { name: 'Bug row' }));
      expect(openPage.mock.calls.at(-1)).toEqual([PLUGIN, 'find', undefined, BUG]);
      expect(screen.getByText(PAGE_UNREACHABLE_MESSAGE)).toBeTruthy();
      expect(screen.queryByText('<b>ipc</b>')).toBeNull();
    });

    it('drops a reply that arrives after the user went back', async () => {
      const fresh = deferred<PageResult>();
      const { navigateBack } = await openBoard({ [BUG_KEY]: [fresh.promise] });
      await click(screen.getByRole('button', { name: 'Bug row' }));
      await navigateBack();
      await act(async () => fresh.resolve(result([badge('Late bug')])));
      expect(heading()).toBe('Board');
      expect(screen.queryByText('Late bug')).toBeNull();
    });

    it('stacks a page opened from an input page, and its crumb for the first input page returns to it as it was', async () => {
      const next = { q: 'bug', id: '12' };
      const { openPage } = await openBoard({
        [BUG_KEY]: [result([badge('Bug list'), rows({ title: 'Bug 12 row', target: { page: 'find', input: next } })])],
        [`find?${JSON.stringify(next)}`]: [result([badge('Bug 12')])],
      });
      await click(screen.getByRole('button', { name: 'Bug row' }));
      await click(screen.getByRole('button', { name: 'Bug 12 row' }));
      expect(crumbs()).toEqual(['Board', 'Find', 'Bug 12']);
      expect(openPage).toHaveBeenCalledTimes(3);

      await click(crumb('Find'));
      expect(crumbs()).toEqual(['Board', 'Bug list']);
      expect(screen.getByRole('button', { name: 'Bug 12 row' })).toBeTruthy();
      expect(openPage).toHaveBeenCalledTimes(3);
      await click(crumb('Board'));
      expect(heading()).toBe('Board');
    });

    it('clears every input page when the user picks another view', async () => {
      await openBoard({ [BUG_KEY]: [result([badge('Bug 12')])], board: [BOARD, BOARD] });
      await click(screen.getByRole('button', { name: 'Bug row' }));
      await click(viewTab('Repos'));
      await click(pageNav().getByRole('button', { name: 'Board' }));
      expect(heading()).toBe('Board');
      expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
    });

    it('does nothing on back navigation while no input page shows', async () => {
      const { navigateBack } = await openBoard({});
      await navigateBack();
      expect(heading()).toBe('Board');
      expect(screen.getByRole('button', { name: 'Bug row' })).toBeTruthy();
    });

    it('opens a target with empty input as before, asking main first and no cache', async () => {
      const { openPage, cachedPage } = await openBoard({ board: [result([rows({ title: 'All', target: { page: 'find', input: {} } })])], find: [result([badge('Everything')])] });
      await click(screen.getByRole('button', { name: 'All' }));
      expect(heading()).toBe('Find');
      expect(screen.getByText('Everything')).toBeTruthy();
      expect(cachedPage).not.toHaveBeenCalled();
      expect(openPage.mock.calls.at(-1)).toEqual([PLUGIN, 'find']);
    });

    it('replaces an action with the STALE card, and pushes nothing, for page input to a page the plugin no longer declares', async () => {
      const { cachedPage } = await openBoard({
        board: [result([], [{ label: 'Gone', target: { page: 'nowhere', input: BUG } }])],
      });
      await click(within(actionRow()).getByRole('button', { name: 'Gone' }));
      expect(rowLabels()).toEqual([`card:${PLUGIN_ERROR_TITLES.STALE}`]);
      expect(heading()).toBe('Board');
      expect(cachedPage).not.toHaveBeenCalled();
    });

    // An input page holding one row or action per way to open another page.
    const BUG_PAGE = result(
      [
        badge('Bug 12'),
        rows(
          { title: 'Other row', target: { page: 'other' } },
          { title: 'Missing row', target: { page: 'nowhere' } },
          { title: 'Detail row', target: { page: 'detail' } },
          { title: 'Missing input row', target: { page: 'nowhere', input: BUG } },
        ),
      ],
      [{ label: 'Other action', target: { page: 'other' } }],
    );
    const NO_PAGE = "The plugin's latest describe declares no such page.";
    const NO_REPO = 'This page shows one repo, and the action that opens it has none.';
    const failed = (kind: 'STALE' | 'NEEDS_REVIEW', message: string): PageResult => ({ ok: false, kind, message, stderr: '' });

    it.each([
      { press: 'Other row', other: [failed('STALE', 'Re-described.')], title: PLUGIN_ERROR_TITLES.STALE, text: 'Re-described.' },
      { press: 'Other row', other: [failed('NEEDS_REVIEW', 'Review it.')], title: PLUGIN_ERROR_TITLES.NEEDS_REVIEW, text: 'Review it.' },
      { press: 'Other row', other: [new Error('<b>ipc</b>')], title: PLUGIN_ERROR_TITLES.SPAWN, text: PAGE_UNREACHABLE_MESSAGE },
      { press: 'Missing row', other: [], title: PLUGIN_ERROR_TITLES.STALE, text: NO_PAGE },
      { press: 'Detail row', other: [], title: PLUGIN_ERROR_TITLES.STALE, text: NO_REPO },
      { press: 'Missing input row', other: [], title: PLUGIN_ERROR_TITLES.STALE, text: NO_PAGE },
      { press: 'Other action', other: [failed('NEEDS_REVIEW', 'Review it.')], title: PLUGIN_ERROR_TITLES.NEEDS_REVIEW, text: 'Review it.' },
      { press: 'Other action', other: [new Error('<b>ipc</b>')], title: PLUGIN_ERROR_TITLES.SPAWN, text: PAGE_UNREACHABLE_MESSAGE },
    ])('shows the error card on the input page, keeping its crumbs and history, when $press fails to open ($title)', async ({ press, other, title, text }) => {
      const { openPage, cachedPage, navigateBack } = await openBoard({ [BUG_KEY]: [BUG_PAGE], other });
      await click(screen.getByRole('button', { name: 'Bug row' }));
      await click(screen.getByRole('button', { name: press }));

      const card = within(screen.getByRole('region', { name: 'Bug 12' })).getByRole('group', { name: title });
      expect(within(card).getByText(text)).toBeTruthy();
      expect(screen.queryByText('<b>ipc</b>')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Other row' })).toBeNull();
      expect(crumbs()).toEqual(['Board', 'Bug 12']);
      expect(screen.queryByRole('heading', { name: 'Other board' })).toBeNull();
      expect(cachedPage).toHaveBeenCalledTimes(1);
      noBack();

      // One back still returns to the board, so the failed open pushed and cleared nothing.
      await navigateBack();
      expect(heading()).toBe('Board');
      expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
      expect(openPage.mock.calls.filter(([, pageId]) => pageId === 'board')).toHaveLength(1);
    });

    it('keeps the STALE card in place of the pressed action on an input page, as on any page', async () => {
      await openBoard({ [BUG_KEY]: [BUG_PAGE], other: [failed('STALE', 'Re-described.')] });
      await click(screen.getByRole('button', { name: 'Bug row' }));
      await click(within(actionRow()).getByRole('button', { name: 'Other action' }));
      expect(rowLabels()).toEqual([`card:${PLUGIN_ERROR_TITLES.STALE}`]);
      expect(screen.getByRole('button', { name: 'Other row' })).toBeTruthy();
      expect(crumbs()).toEqual(['Board', 'Bug 12']);
    });

    it('drops a failed open whose reply arrives after back navigation unmounted its input page and another input page opened', async () => {
      const late = deferred<PageResult>();
      const feature = { q: 'feature' };
      const board = result([
        rows({ title: 'Bug row', target: { page: 'find', input: BUG } }, { title: 'Feature row', target: { page: 'find', input: feature } }),
      ]);
      const { navigateBack } = await openBoard({
        board: [board],
        [BUG_KEY]: [BUG_PAGE],
        [`find?${JSON.stringify(feature)}`]: [result([badge('Feature 3')])],
        other: [late.promise],
      });
      await click(screen.getByRole('button', { name: 'Bug row' }));
      await click(screen.getByRole('button', { name: 'Other row' }));
      await navigateBack();
      await click(screen.getByRole('button', { name: 'Feature row' }));
      await act(async () => late.resolve(failed('NEEDS_REVIEW', 'Review it.')));
      expect(screen.queryByRole('group', { name: PLUGIN_ERROR_TITLES.NEEDS_REVIEW })).toBeNull();
      expect(crumbs()).toEqual(['Board', 'Feature 3']);
      expect(screen.getByRole('region', { name: 'Feature 3' }).querySelector('[data-tone]')?.textContent).toBe('Feature 3');
    });

    // The input page stays mounted, hidden, under the one pushed above it.
    it.each([
      { press: 'Other row', reply: 'NEEDS_REVIEW' },
      { press: 'Other row', reply: 'STALE' },
      { press: 'Other row', reply: 'rejects' },
      { press: 'Other action', reply: 'NEEDS_REVIEW' },
      { press: 'Other action', reply: 'STALE' },
      { press: 'Other action', reply: 'rejects' },
    ] as const)(
      'drops a failed open ($press, $reply) whose reply arrives after another input page was pushed over its own',
      async ({ press, reply }) => {
        let settleLate: () => void = () => {};
        const late = new Promise<PageResult>((resolve, reject) => {
          settleLate = () =>
            reply === 'rejects' ? reject(new Error('<b>ipc</b>')) : resolve(failed(reply, 'Late failure.'));
        });
        const next = { q: 'bug', id: '12' };
        const page = result(
          [badge('Bug 12'), rows({ title: 'Other row', target: { page: 'other' } }, { title: 'Next row', target: { page: 'find', input: next } })],
          [{ label: 'Other action', target: { page: 'other' } }],
        );
        const { navigateBack } = await openBoard({
          [BUG_KEY]: [page],
          [`find?${JSON.stringify(next)}`]: [result([badge('Bug 12 detail')])],
          other: [late],
        });
        await click(screen.getByRole('button', { name: 'Bug row' }));
        await click(screen.getByRole('button', { name: press }));
        await click(screen.getByRole('button', { name: 'Next row' }));
        expect(crumbs()).toEqual(['Board', 'Find', 'Bug 12 detail']);
        await act(async () => settleLate());
        await navigateBack();

        expect(crumbs()).toEqual(['Board', 'Bug 12']);
        expect(screen.queryByRole('group', { name: PLUGIN_ERROR_TITLES[reply === 'rejects' ? 'SPAWN' : reply] })).toBeNull();
        expect(screen.getByRole('button', { name: 'Other row' })).toBeTruthy();
        expect(within(actionRow()).getByRole('button', { name: 'Other action' })).toBeTruthy();
      },
    );

    it('hides the cached age line while a failed open shows, and keeps the card when the fresh reply arrives', async () => {
      const fresh = deferred<PageResult>();
      const cachedResult = BUG_PAGE as PageInputCacheEntry['result'];
      await openBoard({ [BUG_KEY]: [fresh.promise], other: [failed('NEEDS_REVIEW', 'Review it.')] }, async () => ({
        entry: { result: cachedResult, cachedAt: Date.now() - 60 * 60 * 1000, hashes: { command: 'c1' }, inputKeys: ['q'] },
      }));
      await click(screen.getByRole('button', { name: 'Bug row' }));
      expect(screen.getByTestId('plugin-page-age')).toBeTruthy();

      await click(screen.getByRole('button', { name: 'Other row' }));
      expect(screen.getByRole('group', { name: PLUGIN_ERROR_TITLES.NEEDS_REVIEW })).toBeTruthy();
      expect(screen.queryByTestId('plugin-page-age')).toBeNull();

      await act(async () => fresh.resolve(BUG_PAGE));
      expect(screen.getByRole('group', { name: PLUGIN_ERROR_TITLES.NEEDS_REVIEW })).toBeTruthy();
      expect(screen.queryByTestId('plugin-page-age')).toBeNull();
    });

    it.each(['Other row', 'Other action'])(
      'drops a failed open from %s whose reply arrives after the mounted input page switched to another input',
      async (press) => {
        const late = deferred<PageResult>();
        const actionOpenPage = vi.fn(() => late.promise);
        const feature = { q: 'feature' };
        const openPage = async (_plugin: string, _page: string, _repo: string | undefined, input: PageInput) =>
          input.q === 'bug' ? BUG_PAGE : result([badge('Feature 3')]);
        const cachedPage = async () => ({ entry: null });
        const crumbParts = [{ label: 'Board', onSelect: () => {} }];
        const actionHandlers = handlers({ openPage: actionOpenPage });
        const page = (input: PageInput) => (
          <PluginInputPage
            openPage={openPage}
            cachedPage={cachedPage}
            pluginPath={PLUGIN}
            pageId="find"
            repoRealpath={null}
            input={input}
            crumbs={crumbParts}
            actionHandlers={actionHandlers}
          />
        );
        const { rerender } = render(page(BUG));
        await settle();
        await click(screen.getByRole('button', { name: press }));
        expect(actionOpenPage).toHaveBeenCalledTimes(1);

        rerender(page(feature));
        await settle();
        expect(crumbs()).toEqual(['Board', 'Feature 3']);
        await act(async () => late.resolve(failed('NEEDS_REVIEW', 'Review it.')));
        expect(screen.queryByRole('group', { name: PLUGIN_ERROR_TITLES.NEEDS_REVIEW })).toBeNull();
        expect(screen.getByRole('region', { name: 'Feature 3' }).querySelector('[data-tone]')?.textContent).toBe('Feature 3');
      },
    );

    it.each([
      {
        from: 'a nav page input page',
        open: async () => {
          const app = await openBoard({ [BUG_KEY]: [BUG_PAGE], other: [status([{ label: 'Board again', target: { page: 'board' } }])] });
          await click(screen.getByRole('button', { name: 'Bug row' }));
          await click(screen.getByRole('button', { name: 'Other row' }));
          return app;
        },
        landed: () => {
          expect(heading()).toBe('Other board');
          expect(rowLabels()).toEqual(['Board again']);
          expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
        },
        calls: [[PLUGIN, 'board'], [PLUGIN, 'find', undefined, BUG], [PLUGIN, 'other']],
      },
      {
        from: 'a repo page input page',
        open: async () => {
          const task = { task: 't-1' };
          const app = await openDetail({
            [`detail@${REPO}`]: [result([], [{ label: 'Open task', target: { page: 'task', input: task } }]), result([badge('Detail again')])],
            [`task@${REPO}?${JSON.stringify(task)}`]: [result([badge('T1'), rows({ title: 'Detail row', target: { page: 'detail' } })])],
          });
          await click(within(actionRow()).getByRole('button', { name: 'Open task' }));
          await click(screen.getByRole('button', { name: 'Detail row' }));
          return app;
        },
        landed: () => {
          expect(detailTab()).toBeTruthy();
          expect(screen.getByText('Detail again')).toBeTruthy();
          expect(crumbs()).toEqual(['Repos', 'app']);
        },
        calls: [[PLUGIN, 'detail', REPO], [PLUGIN, 'task', REPO, { task: 't-1' }], [PLUGIN, 'detail', REPO]],
      },
    ])('opens a row page target without input from $from as that plain page, leaving no input page to go back to', async ({ open, landed, calls }) => {
      const { openPage, navigateBack } = await open();
      landed();
      expect(openPage.mock.calls).toEqual(calls);
      await navigateBack();
      landed();
    });

    it('shows the fixed error card on the input page when its page handler itself rejects', async () => {
      const openPage = vi.fn(async () => Promise.reject(new Error('<b>ipc</b>')));
      render(
        <PluginInputPage
          openPage={async () => BUG_PAGE}
          cachedPage={async () => ({ entry: null })}
          pluginPath={PLUGIN}
          pageId="find"
          repoRealpath={null}
          input={BUG}
          crumbs={[{ label: 'Board', onSelect: () => {} }]}
          actionHandlers={handlers({ openPage })}
        />,
      );
      await settle();
      await click(screen.getByRole('button', { name: 'Other row' }));
      expect(openPage.mock.calls).toEqual([['other', undefined]]);
      expect(screen.getByText(PAGE_REQUEST_FAILED.message)).toBeTruthy();
      expect(screen.queryByText('<b>ipc</b>')).toBeNull();
      expect(crumbs()).toEqual(['Board', 'Bug 12']);
    });
  });
});
