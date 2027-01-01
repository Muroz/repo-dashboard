// The open Settings plugin row, measured in Chromium (R-182, R-183, ADR-0070
// clause 4): the body's padding and gaps come from the layout tokens, every
// value starts in one shared column, the row's list item is the only box, the
// warning is one normal-weight paragraph behind an amber icon, and the group
// labels use the heading ramp's group label. The padding and border checks run
// on every body the row can show, error cards and the loading line included,
// and the group gap check on every body with more than one group.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { PluginDescribe, PluginReview, PluginsApi, PluginSummary } from '../../shared/types';
import { PluginsSection } from '../views/settings/PluginsSection';
import { fixedSettingsApi } from '../views/settings/settingsTesting';

afterEach(cleanup);

const LONG_PATH = `/Users/me/${'a-long-folder-name/'.repeat(20)}flows`;
const LONG_LABEL = 'A long label that the plugin chose '.repeat(6).trim();

const PLUGIN: PluginSummary = {
  path: LONG_PATH,
  kind: 'folder',
  enabled: true,
  status: 'Enabled',
  name: 'Flows',
  version: '1.0.0',
  describe: {
    protocolVersion: 1,
    name: 'Flows',
    version: '1.0.0',
    contributions: [
      { kind: 'repo.card', id: 'badge', title: LONG_LABEL, view: 'summary' },
      { kind: 'nav.page', id: 'all', title: 'All flows', view: 'overview' },
    ],
    actions: [
      { id: 'build', label: LONG_LABEL, scope: 'repo' },
      { id: 'sync', label: 'Sync all', scope: 'none' },
    ],
    capabilities: { writesFiles: false, usesNetwork: true, runsCommandsInRepos: true },
  },
};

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

/** Renders the Plugins section with `plugin` stored, `api` patched over the fixed one, and opens its row. */
async function openRow(plugin: PluginSummary = PLUGIN, api: Partial<PluginsApi> = {}) {
  render(<PluginsSection api={{ ...fixedSettingsApi({ plugins: [plugin] }).plugins, ...api }} />);
  await act(async () => {});
  const header = screen.getByRole('button', { name: /^Flows/ });
  await act(async () => void fireEvent.click(header));
  const row = header.closest('li')!;
  const body = screen.getByTestId('plugin-row-body');
  expect(row.contains(body)).toBe(true);
  return { row, header, body };
}

const NEEDS_REVIEW: PluginSummary = { ...PLUGIN, enabled: false, status: 'Needs review', version: null, describe: null };

const reviewOf = (result: Extract<PluginReview, { stage: 'review' }>['result']): PluginReview => ({
  stage: 'review',
  path: LONG_PATH,
  kind: 'folder',
  commandPath: `${LONG_PATH}/run`,
  result,
  hashes: { command: 'abc', manifest: 'def' },
});

const VERSION_0_DESCRIBE: PluginDescribe = {
  protocolVersion: 0,
  name: 'Flows',
  version: '1.0.0',
  contributions: [{ kind: 'repo.card', id: 'badge', title: LONG_LABEL, view: 'summary' }],
  capabilities: { writesFiles: false, usesNetwork: false, runsCommandsInRepos: true },
};

/**
 * Every body an open row can show, each reached the way a user reaches it.
 * `single` marks a body with one child, which has no gap between groups to measure.
 */
const BODIES: { name: string; single?: true; open: () => Promise<{ row: HTMLElement; body: HTMLElement }> }[] = [
  { name: 'the details of an enabled plugin', open: () => openRow() },
  {
    name: 'the details of a version 0 plugin',
    open: async () => {
      const opened = await openRow({ ...PLUGIN, describe: VERSION_0_DESCRIBE });
      expect(screen.getByTestId('plugin-review-protocol-version').textContent).toBe('0');
      expect(screen.queryByRole('group', { name: 'Actions' })).toBeNull();
      return opened;
    },
  },
  {
    name: 'the details of an enabled plugin with no describe',
    open: () => openRow({ ...PLUGIN, version: null, describe: null }),
  },
  {
    name: 'the details of a disabled plugin with no describe',
    open: () => openRow({ ...PLUGIN, enabled: false, status: 'Disabled', version: null, describe: null }),
  },
  {
    name: 'the body while the plugin is read',
    single: true,
    open: async () => {
      const opened = await openRow(NEEDS_REVIEW, { review: () => new Promise<PluginReview>(() => {}) });
      expect(opened.body.textContent).toBe('Reading the plugin…');
      return opened;
    },
  },
  {
    name: 'the review of a plugin that needs one',
    open: () => openRow(NEEDS_REVIEW, { review: async () => reviewOf({ ok: true, value: PLUGIN.describe! }) }),
  },
  {
    name: 'the warning before an executable runs',
    open: () => openRow({ ...NEEDS_REVIEW, kind: 'executable' }, { review: async () => ({ stage: 'warning', path: LONG_PATH }) }),
  },
  {
    name: 'a failed describe',
    open: async () => {
      const opened = await openRow(NEEDS_REVIEW, {
        review: async () => reviewOf({ ok: false, kind: 'EXIT', message: 'The plugin exited with code 1.', stderr: 'trace' }),
      });
      expect(screen.getByRole('group', { name: 'Plugin exited with an error' })).toBeTruthy();
      return opened;
    },
  },
  {
    name: 'the details after a rejected disable',
    open: async () => {
      const opened = await openRow(PLUGIN, {
        disable: async () => ({ ok: false, error: 'NEEDS_REVIEW', message: 'The plugin changed.' }),
      });
      await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Disable' })));
      expect(screen.getByRole('group', { name: 'Plugin changed — review it in Settings' })).toBeTruthy();
      return opened;
    },
  },
];

const SIDES = ['borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth'] as const;

/** The vertical space from the bottom of each element to the top of the next. */
const gapsBetween = (elements: Element[]) =>
  elements.slice(1).map((element, index) => {
    const above = elements[index]!.getBoundingClientRect();
    return element.getBoundingClientRect().top - above.bottom;
  });

const expectAllClose = (values: number[], expected: number) => {
  expect(values.length).toBeGreaterThan(0);
  for (const value of values) expect(Math.abs(value - expected)).toBeLessThanOrEqual(0.5);
};

describe('the open plugin row', () => {
  it('draws the warning in normal weight with the icon in the warning colour', async () => {
    const { body } = await openRow();
    const warning = body.firstElementChild!;
    expect(warning.tagName).toBe('P');
    expect(getComputedStyle(warning).fontWeight).toBe('400');
    const icon = warning.querySelector('svg')!;
    expect(getComputedStyle(icon).color).toBe(resolved('color', '--color-status-warning-fg'));
  });

  it('pads the body with --space-panel and spaces groups by --space-group and items by --space-item', async () => {
    const { body } = await openRow();
    const panel = resolved('padding-top', '--space-panel');
    const style = getComputedStyle(body);
    expect([style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft]).toEqual([panel, panel, panel, panel]);

    const groupGap = parseFloat(resolved('row-gap', '--space-group'));
    const itemGap = parseFloat(resolved('row-gap', '--space-item'));
    expect(groupGap).toBeGreaterThan(itemGap);
    // The warning, then the five groups.
    const groups = [...body.children];
    expect(groups).toHaveLength(6);
    expectAllClose(gapsBetween(groups), groupGap);

    const [, facts, where, actions, claims, buttons] = groups;
    expectAllClose(gapsBetween([...facts!.querySelectorAll(':scope > dd')]), itemGap);
    expectAllClose(gapsBetween([...where!.querySelectorAll('li')]), itemGap);
    expectAllClose(gapsBetween([...actions!.querySelectorAll('li')]), itemGap);
    expectAllClose(gapsBetween([...claims!.querySelectorAll('dd')]), itemGap);
    const [disable, remove] = buttons!.querySelectorAll('button');
    expectAllClose([remove!.getBoundingClientRect().left - disable!.getBoundingClientRect().right], itemGap);
  });

  it('starts every value at the same x, with a long path and long labels', async () => {
    const { body } = await openRow();
    const facts = [...body.querySelectorAll(':scope > dl > dd')];
    expect(facts.map((value) => value.textContent)).toEqual([PLUGIN.status, LONG_PATH, 'Flows', '1.0.0', '1']);
    const groupValues = [...body.querySelectorAll(':scope > [role="group"] > h3 + div')];
    expect(groupValues).toHaveLength(2);
    expect(groupValues[0]!.textContent).toContain(LONG_LABEL);
    expect(groupValues[1]!.textContent).toContain(LONG_LABEL);
    const claims = screen.getByRole('group', { name: 'What the plugin says it does' });
    const claimValues = [...claims.querySelectorAll('dd')];
    expect(claimValues.map((value) => value.textContent)).toEqual(['No', 'Yes', 'Yes']);

    const values = [...facts, ...groupValues, ...claimValues];
    const lefts = values.map((value) => value.getBoundingClientRect().left);
    for (const left of lefts) expect(Math.abs(left - lefts[0]!)).toBeLessThanOrEqual(0.5);
    // The long values wrap inside the body rather than push past it.
    const right = body.getBoundingClientRect().right - parseFloat(getComputedStyle(body).paddingRight);
    for (const value of values) {
      expect(value.getBoundingClientRect().right).toBeLessThanOrEqual(right + 0.5);
    }
  });

  it('puts each claim in the shared label and value columns, with no third column', async () => {
    const { body } = await openRow();
    const labelLeft = body.querySelector(':scope > dl > dt')!.getBoundingClientRect().left;
    const valueLeft = body.querySelector(':scope > dl > dd')!.getBoundingClientRect().left;
    expect(valueLeft).toBeGreaterThan(labelLeft);

    const claims = screen.getByRole('group', { name: 'What the plugin says it does' });
    const terms = [...claims.querySelectorAll('dt')];
    expect(terms.map((term) => term.textContent)).toEqual(['Writes files', 'Uses the network', 'Runs commands in your repos']);
    for (const term of terms) expect(Math.abs(term.getBoundingClientRect().left - labelLeft)).toBeLessThanOrEqual(0.5);
    for (const value of claims.querySelectorAll('dd')) {
      expect(Math.abs(value.getBoundingClientRect().left - valueLeft)).toBeLessThanOrEqual(0.5);
    }

    // Every grid item in the body starts in the label or the value column.
    const items = [...body.querySelectorAll('*')].filter(
      (element) => element.parentElement !== null && getComputedStyle(element.parentElement).display === 'grid',
    );
    expect(items.length).toBeGreaterThan(10);
    for (const item of items) {
      const left = item.getBoundingClientRect().left;
      expect(
        Math.min(Math.abs(left - labelLeft), Math.abs(left - valueLeft)),
        item.outerHTML.slice(0, 80),
      ).toBeLessThanOrEqual(0.5);
    }
  });

  it.each(BODIES)('pads $name with --space-panel', async ({ open, single }) => {
    const { body } = await open();
    const panel = resolved('padding-top', '--space-panel');
    const style = getComputedStyle(body);
    expect([style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft]).toEqual([panel, panel, panel, panel]);
    if (single) expect(body.children).toHaveLength(1);
  });

  it.each(BODIES.filter((entry) => !entry.single))('spaces the groups of $name by --space-group', async ({ open }) => {
    const { body } = await open();
    const groups = [...body.children];
    expect(groups.length).toBeGreaterThan(1);
    expectAllClose(gapsBetween(groups), parseFloat(resolved('row-gap', '--space-group')));
  });

  // An error card after a failed call is no exception: inside the row it draws no box.
  it.each(BODIES)('keeps the border on the row alone, apart from its controls, in $name', async ({ open }) => {
    const { row } = await open();
    expect(parseFloat(getComputedStyle(row).borderTopWidth)).toBeGreaterThan(0);
    const others = [...row.querySelectorAll('*')].filter((element) => !element.matches('button, input, [role=checkbox]'));
    expect(others.length).toBeGreaterThan(3);
    for (const element of others) {
      const style = getComputedStyle(element);
      expect(
        SIDES.map((side) => style[side]),
        element.outerHTML.slice(0, 80),
      ).toEqual(['0px', '0px', '0px', '0px']);
    }
  });

  it('takes the header and button insets from the layout and plugin control tokens', async () => {
    const { row, header } = await openRow();
    // Odd values no spacing step has, so a raw step in place of a token shows.
    row.style.setProperty('--space-item', '7px');
    row.style.setProperty('--size-plugin-control-padding-block', '3px');
    row.style.setProperty('--size-plugin-control-padding-inline', '5px');
    const headerStyle = getComputedStyle(header);
    expect([headerStyle.columnGap, headerStyle.paddingTop, headerStyle.paddingBottom]).toEqual(['7px', '3px', '3px']);
    const buttons = [...row.querySelectorAll('button')].filter((button) => button !== header);
    expect(buttons.map((button) => button.textContent)).toEqual(['Disable', 'Remove']);
    for (const button of buttons) {
      const style = getComputedStyle(button);
      expect([style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft]).toEqual(['3px', '5px', '3px', '5px']);
    }
  });

  it('sizes the group labels with the group label tokens', async () => {
    const { body } = await openRow();
    const labels = [...body.querySelectorAll('h3')];
    expect(labels.map((label) => label.textContent)).toEqual(['Where it appears', 'Actions', 'What the plugin says it does']);
    const size = resolved('font-size', '--font-size-group-label');
    const weight = resolved('font-weight', '--font-weight-group-label');
    for (const label of labels) {
      expect(getComputedStyle(label).fontSize).toBe(size);
      expect(getComputedStyle(label).fontWeight).toBe(weight);
    }
  });
});
