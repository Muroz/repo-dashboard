// The decision block's StyleX look, measured in Chromium: the block's border
// and radius, the hover colours of the notes field and of every button in the
// options row and the confirm panel, disabled main and secondary buttons that
// keep their colours under the pointer, the token focus ring on the notes field
// and every enabled button, and a long unbroken title that wraps (ADR-0017
// clause 7, ADR-0058 clause 1).

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import type { PluginDecision, PluginJobRecord, PluginJobUpdate, PluginJobsApi, PluginsApi } from '../../shared/types';
import { createJobsStore, JobsStoreProvider } from '../store/jobsStore';
import { DecisionBlock } from './DecisionBlock';

afterEach(cleanup);

const PLUGIN = '/plugins/alpha';
const LONG_TITLE = 'x'.repeat(400);

const DECISION: PluginDecision = {
  type: 'decision',
  id: 'gate',
  title: 'Merge the branch?',
  summary: 'All checks passed.',
  options: [
    { id: 'merge', label: 'Merge' },
    { id: 'drop', label: 'Drop' },
    { id: 'retry', label: 'Retry' },
  ],
  requiresNotes: ['retry'],
};

const RECORD: PluginJobRecord = {
  pluginPath: PLUGIN,
  jobId: 'job-1',
  actionId: 'build',
  input: {},
  repo: '/code/app',
  startedAt: '2026-12-01T10:00:00.000Z',
  state: 'waiting',
  history: { entries: [], dropped: 0 },
  lastOpenedAt: null,
};

/** What `property` computes to when set to `value`, in the page's current theme. */
function computed(property: string, value: string): string {
  const probe = document.createElement('div');
  probe.style.setProperty(property, value);
  document.body.append(probe);
  const result = getComputedStyle(probe).getPropertyValue(property);
  probe.remove();
  expect(result).not.toBe('');
  return result;
}

/** Renders the decision with its job waiting on it, so its buttons start enabled. */
function show(decision: PluginDecision = DECISION) {
  let listener: ((update: PluginJobUpdate) => void) | undefined;
  const store = createJobsStore({
    listJobs: async () => [],
    setVisibleJobs: async () => undefined,
    onJobUpdate: (next) => {
      listener = next;
      return () => {};
    },
  });
  store.start();
  store.runReplied({ ok: true, jobId: 'job-1', job: RECORD });
  listener?.({ type: 'decision', key: { pluginPath: PLUGIN, jobId: 'job-1' }, decision });
  render(
    <div style={{ width: 'calc(var(--space-8) * 10)' }}>
      <JobsStoreProvider value={store}>
        <DecisionBlock
          pluginPath={PLUGIN}
          jobId="job-1"
          decision={decision}
          answer={vi.fn<PluginJobsApi['answer']>()}
          cancellable={false}
          jobState="waiting"
          done={false}
          cancel={vi.fn<PluginJobsApi['cancel']>()}
          openLink={vi.fn<PluginsApi['openLink']>()}
        />
      </JobsStoreProvider>
    </div>,
  );
}

const block = () => screen.getByTestId('decision');
const button = (name: string) => screen.getByRole('button', { name });
const notes = () => screen.getByRole('textbox', { name: 'Notes' });

function ring(element: Element) {
  const { outlineStyle, outlineWidth, outlineColor, outlineOffset } = getComputedStyle(element);
  return { outlineStyle, outlineWidth, outlineColor, outlineOffset };
}

const TOKEN_RING = () => ({
  outlineStyle: 'solid',
  outlineWidth: computed('outline-width', 'var(--focus-ring-width)'),
  outlineColor: computed('outline-color', 'var(--focus-ring-color)'),
  outlineOffset: computed('outline-offset', 'var(--focus-ring-offset)'),
});

describe('the decision block', () => {
  it('has a 1px border in the border token and the medium radius', () => {
    show();
    const style = getComputedStyle(block());
    expect(style.borderTopWidth).toBe('1px');
    expect(style.borderTopStyle).toBe('solid');
    expect(style.borderTopColor).toBe(computed('border-top-color', 'var(--color-border)'));
    expect(style.borderTopLeftRadius).toBe(computed('border-top-left-radius', 'var(--radius-md)'));
    expect(style.backgroundColor).toBe(computed('background-color', 'var(--color-surface-raised)'));
  });

  it('wraps a long title with no spaces inside the block', () => {
    show({ ...DECISION, title: LONG_TITLE });
    const title = screen.getByRole('heading', { name: LONG_TITLE });
    expect(title.getBoundingClientRect().right).toBeLessThanOrEqual(block().getBoundingClientRect().right);
    expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth);
  });
});

// `drop` discards work, so pressing Drop opens the confirm panel.
const DISCARDING: PluginDecision = { ...DECISION, discards: ['drop'] };

/** Shows `DISCARDING` and presses Drop, so the Confirm and Cancel buttons render. */
async function showConfirm() {
  show(DISCARDING);
  await userEvent.click(button('Drop'));
  await waitFor(() => expect(screen.getByRole('group', { name: 'Confirm discarding work' })).toBeTruthy());
}

interface HoverCase {
  name: string;
  setup: () => void | Promise<void>;
  target: () => HTMLElement;
  variant?: 'main' | 'secondary';
  /** Background and border before the pointer arrives; `undefined` skips that check. */
  rest: { background?: string; border: string };
  hover: { background?: string; border: string };
}

const HOVER_CASES: HoverCase[] = [
  {
    name: 'the main button',
    setup: () => show(),
    target: () => button('Merge'),
    variant: 'main',
    rest: { background: 'var(--color-accent)', border: 'var(--color-accent)' },
    hover: { background: 'var(--color-accent-hover)', border: 'var(--color-accent-hover)' },
  },
  {
    name: 'a secondary button',
    setup: () => show(),
    target: () => button('Drop'),
    variant: 'secondary',
    rest: { background: 'var(--color-control-bg)', border: 'var(--color-control-border)' },
    hover: { background: 'var(--color-control-bg-hover)', border: 'var(--color-control-border-hover)' },
  },
  {
    name: 'the notes field',
    setup: () => show(),
    target: notes,
    rest: { border: 'var(--color-control-border)' },
    hover: { border: 'var(--color-control-border-hover)' },
  },
  {
    name: 'the Confirm button',
    setup: showConfirm,
    target: () => button('Confirm'),
    variant: 'main',
    rest: { background: 'var(--color-accent)', border: 'var(--color-accent)' },
    hover: { background: 'var(--color-accent-hover)', border: 'var(--color-accent-hover)' },
  },
  {
    name: 'the confirm panel’s Cancel button',
    setup: showConfirm,
    target: () => button('Cancel'),
    variant: 'secondary',
    rest: { background: 'var(--color-control-bg)', border: 'var(--color-control-border)' },
    hover: { background: 'var(--color-control-bg-hover)', border: 'var(--color-control-border-hover)' },
  },
];

function expectColours(element: HTMLElement, colours: { background?: string; border: string }) {
  const style = getComputedStyle(element);
  if (colours.background !== undefined) {
    expect(style.backgroundColor).toBe(computed('background-color', colours.background));
  }
  expect(style.borderTopColor).toBe(computed('border-top-color', colours.border));
}

describe('the decision buttons', () => {
  it.each(HOVER_CASES)('turns $name to its hover colours under the pointer', async (c) => {
    await c.setup();
    const target = c.target();
    if (c.variant !== undefined) expect(target.dataset.variant).toBe(c.variant);
    expectColours(target, c.rest);
    await userEvent.hover(target);
    await waitFor(() => expectColours(target, c.hover));
  });

  // Each disabled button keeps its resting colours under the pointer and dims.
  it.each([
    {
      name: 'a secondary button waiting for notes',
      decision: DECISION,
      label: 'Retry',
      colours: { background: 'var(--color-control-bg)', border: 'var(--color-control-border)' },
    },
    {
      name: 'a main button waiting for notes',
      decision: { ...DECISION, requiresNotes: ['merge'] },
      label: 'Merge',
      colours: { background: 'var(--color-accent)', border: 'var(--color-accent)' },
    },
  ])('keeps $name in its colours under the pointer and dims it', async ({ decision, label, colours }) => {
    show(decision);
    const target = button(label) as HTMLButtonElement;
    expect(target.disabled).toBe(true);
    await userEvent.hover(target, { force: true });
    expectColours(target, colours);
    const style = getComputedStyle(target);
    expect(style.opacity).toBe('0.6');
    expect(style.cursor).toBe('default');
  });

  it('rings the notes field and every enabled button with the focus ring tokens on keyboard focus', async () => {
    show();
    expect(ring(button('Merge')).outlineStyle).toBe('none');
    expect(ring(button('Drop')).outlineStyle).toBe('none');
    notes().focus();
    await waitFor(() => expect(ring(notes())).toEqual(TOKEN_RING()));
    for (const label of ['Merge', 'Drop']) {
      await userEvent.keyboard('{Tab}');
      await waitFor(() => expect(document.activeElement).toBe(button(label)));
      expect(ring(button(label))).toEqual(TOKEN_RING());
    }
  });

  it('rings the Confirm and Cancel buttons with the focus ring tokens on keyboard focus', async () => {
    await showConfirm();
    expect(ring(button('Confirm')).outlineStyle).toBe('none');
    // Merge, Drop and Retry are disabled while the panel shows, so Tab goes from the notes to Confirm.
    notes().focus();
    for (const label of ['Confirm', 'Cancel']) {
      await userEvent.keyboard('{Tab}');
      await waitFor(() => expect(document.activeElement).toBe(button(label)));
      expect(ring(button(label))).toEqual(TOKEN_RING());
    }
  });
});
