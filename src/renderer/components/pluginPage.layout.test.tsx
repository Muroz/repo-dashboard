// The nav page and the repo page, measured in Chromium at the 960px viewport
// the layout project sets: the action row and the primitives sit exactly
// `--space-section` apart (except the repo page's action row, noted below),
// a primitive's SectionHeading outranks every document heading, and a list
// row with a target stops at `--size-target-row-max-width` with its chevron
// inside it (ADR-0070 clause 4, ADR-0071 clause 4, ADR-0068 clause 4).

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginRunResult, PluginStatus } from '../../shared/types';
import type { PluginActionHandlers } from '../plugins/PluginActionRow';
import { PluginNavPage } from '../plugins/PluginNavPage';
import { PluginRepoPage } from '../plugins/PluginRepoPage';

afterEach(cleanup);

/** What `property` computes to when set to `var(token)`, so Chromium resolves the token chain. */
function resolved(property: string, token: string): string {
  const probe = document.createElement('div');
  probe.style.setProperty(property, `var(${token})`);
  document.body.append(probe);
  const value = getComputedStyle(probe).getPropertyValue(property);
  probe.remove();
  expect(value).not.toBe('');
  return value;
}

const STATUS = {
  ok: true,
  value: {
    protocolVersion: 1,
    actions: [{ label: 'Open detail', target: { page: 'detail' } }],
    primitives: [
      {
        type: 'list',
        title: 'Tasks',
        groups: [{ items: [{ title: 'Open task', detail: 'step 2 of 5', target: { page: 'detail' } }] }],
      },
      { type: 'table', title: 'Branches', columns: ['Name', 'Ahead'], rows: [['main', 0]] },
      { type: 'document', title: 'Guide', markdown: '# One\n\nText.\n\n## Two\n\n### Three\n\n#### Four\n\n##### Five' },
    ],
  },
} as PluginRunResult<PluginStatus>;

const handlers: PluginActionHandlers = {
  declared: [],
  runAction: vi.fn(),
  onOpenJob: vi.fn(),
  openPage: vi.fn(async () => null),
};

async function mountNavPage() {
  render(
    <PluginNavPage openPage={vi.fn(async () => STATUS)} pluginPath="/plugins/alpha" pageId="board" title="Board" actionHandlers={handlers} />,
  );
  await act(async () => {});
}

async function mountRepoPage() {
  render(
    <PluginRepoPage
      openPage={vi.fn(async () => STATUS)}
      pluginPath="/plugins/alpha"
      pageId="board"
      repoRealpath="/repos/one"
      title="Board"
      repoName="one"
      actionHandlers={handlers}
    />,
  );
  await act(async () => {});
}

const sectionHeadings = () => screen.getAllByTestId('section-heading');
const actionRow = () => screen.getByRole('group', { name: 'Page actions' });

/** The list, table and document blocks, found from their headings so the page's own wrappers don't matter. */
function primitiveBlocks(): Element[] {
  const [first, second] = sectionHeadings();
  let block: Element = first!;
  while (!block.parentElement!.contains(second!)) block = block.parentElement!;
  const blocks = [...block.parentElement!.children].filter((child) => child !== actionRow());
  expect(blocks).toHaveLength(3);
  return blocks;
}

function sectionSpace(): number {
  const space = parseFloat(resolved('row-gap', '--space-section'));
  expect(space).toBeGreaterThan(0);
  return space;
}

// `PluginRepoPage` draws its action row outside `PluginView`, in its own
// column with a `--space-6` gap, so that one gap is wrong there. That file is
// outside this change, so the case is marked as failing: it turns red, and
// needs its marker removed, once the repo page puts the row inside the view.
describe.each([
  { page: 'the nav page', mount: mountNavPage, actionGap: it },
  { page: 'the repo page', mount: mountRepoPage, actionGap: it.fails },
])('plugin page spacing on $page', ({ mount, actionGap }) => {
  beforeEach(async () => {
    await mount();
  });

  it('puts --space-section between each pair of primitives', () => {
    const blocks = primitiveBlocks().map((block) => block.getBoundingClientRect());
    const space = sectionSpace();
    for (let index = 1; index < blocks.length; index += 1) {
      expect(blocks[index]!.top - blocks[index - 1]!.bottom).toBeCloseTo(space, 1);
    }
  });

  actionGap('puts --space-section between the action row and the first primitive', () => {
    const row = actionRow().getBoundingClientRect();
    const first = primitiveBlocks()[0]!.getBoundingClientRect();
    expect(first.top - row.bottom).toBeCloseTo(sectionSpace(), 1);
  });
});

describe('plugin page layout', () => {
  beforeEach(mountNavPage);

  it("draws each primitive's SectionHeading larger than every heading inside the document", () => {
    const headings = sectionHeadings();
    expect(headings.map((heading) => heading.textContent)).toEqual(['Tasks', 'Branches', 'Guide']);
    const content = headings[2]!.nextElementSibling!;
    const docHeadings = [...content.querySelectorAll('h1, h2, h3, h4, h5, h6')];
    expect(docHeadings.map((heading) => heading.textContent)).toEqual(['One', 'Two', 'Three', 'Four', 'Five']);
    const largestDoc = Math.max(...docHeadings.map((heading) => parseFloat(getComputedStyle(heading).fontSize)));
    for (const heading of headings) {
      expect(parseFloat(getComputedStyle(heading).fontSize)).toBeGreaterThan(largestDoc);
    }
  });

  it('caps a target row at --size-target-row-max-width and keeps its chevron inside the row', () => {
    const row = screen.getByRole('button', { name: /Open task/ });
    const box = row.getBoundingClientRect();
    const cap = parseFloat(resolved('width', '--size-target-row-max-width'));
    expect(window.innerWidth).toBe(960);
    expect(box.width).toBeLessThanOrEqual(cap);
    // The cap is what stops the row: the list around it is wider.
    expect(row.closest('ul')!.getBoundingClientRect().width).toBeGreaterThan(cap);
    const chevron = row.querySelector('svg')!.getBoundingClientRect();
    expect(chevron.right).toBeLessThanOrEqual(box.right);
    expect(chevron.left).toBeGreaterThanOrEqual(box.left);
  });
});
