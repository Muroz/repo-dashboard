// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pluginContributions } from '../../src/main/plugins/pluginIpc';
import {
  activeJobFor,
  PAGE_REQUEST_FAILED,
  PluginActionButton,
  type PluginActionDescriptor,
} from '../../src/renderer/plugins/PluginActionButton';
import { PluginCardProvider, PluginCardSlot } from '../../src/renderer/plugins/PluginCardSlot';
import { Button, type ButtonProps } from '../../src/renderer/components/patterns/Button';
import { slotLinkClassName } from '../../src/renderer/components/repoCard/CardSlotButtons';
import { chooseOption } from '../../src/renderer/components/selectTesting';
import {
  createJobsStore,
  JobsStoreProvider,
  jobsLoaded,
  initialJobsState,
  type JobsStore,
} from '../../src/renderer/store/jobsStore';
import {
  applyResult,
  initialPluginState,
  pluginDisabledInSettings,
  scanStarted,
  setContributions,
} from '../../src/renderer/store/pluginStore';
import type {
  PluginAction,
  PluginDescribe,
  PluginJobRecord,
  PluginJobState,
  PluginRecord,
  PluginRunResult,
  PluginStatus,
  RunActionRequest,
  RunActionResult,
} from '../../src/shared/types';

afterEach(cleanup);

const PLUGIN = '/plugins/deploy';
const REPO = '/repos/app';

const record = (overrides: Partial<PluginJobRecord> = {}): PluginJobRecord => ({
  pluginPath: PLUGIN,
  jobId: 'job-1',
  actionId: 'ship',
  input: {},
  repo: REPO,
  startedAt: '2026-12-01T00:00:00.000Z',
  state: 'running',
  history: { entries: [], dropped: 0 },
  lastOpenedAt: null,
  ...overrides,
});

const started = (jobId = 'job-9'): RunActionResult => ({ ok: true, jobId, job: record({ jobId }) });

const FULL: PluginActionDescriptor = {
  id: 'ship',
  label: 'Ship it',
  confirm: 'Ship the main branch to production?',
  inputs: [
    { id: 'note', label: 'Release note', type: 'text' },
    { id: 'count', label: 'Replicas', type: 'number' },
    { id: 'dry', label: 'Dry run', type: 'boolean' },
  ],
};

function renderButton(
  action: PluginActionDescriptor,
  {
    reply = started(),
    store = null,
    repo = REPO,
  }: { reply?: RunActionResult | Promise<RunActionResult>; store?: JobsStore | null; repo?: string | null } = {},
) {
  const runAction = vi.fn(async (_request: RunActionRequest) => reply);
  const onOpenJob = vi.fn();
  const button = (
    <PluginActionButton variant="secondary" pluginPath={PLUGIN} action={action} repo={repo} runAction={runAction} onOpenJob={onOpenJob} />
  );
  render(store === null ? button : <JobsStoreProvider value={store}>{button}</JobsStoreProvider>);
  return { runAction, onOpenJob };
}

const dialog = () => screen.getByRole('dialog');
const press = (name: string | RegExp) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));

function fillForm() {
  const form = within(dialog());
  const note = form.getByRole('textbox', { name: 'Release note' });
  fireEvent.change(note, { target: { value: 'v2' } });
  fireEvent.blur(note);
  const count = form.getByRole('spinbutton', { name: 'Replicas' });
  fireEvent.change(count, { target: { value: '3' } });
  fireEvent.blur(count);
  fireEvent.click(form.getByRole('switch', { name: 'Dry run' }));
}

describe('pressing an action with a confirmation and inputs', () => {
  it('opens one dialog with the confirmation above the form and one Run button, and calls runAction and onOpenJob once each, after Run, with the form values', async () => {
    const { runAction, onOpenJob } = renderButton(FULL);
    await press('Ship it');

    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    const text = within(dialog()).getByText('Ship the main branch to production?');
    expect(text.tagName).toBe('P');
    const form = within(dialog()).getByRole('group', { name: 'Action input' });
    expect(text.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(dialog()).getAllByRole('button').map((button) => button.textContent)).toEqual(['Cancel', 'Run']);
    expect(runAction).not.toHaveBeenCalled();

    const run = within(dialog()).getByRole('button', { name: 'Run' }) as HTMLButtonElement;
    expect(run.disabled).toBe(true);
    expect(runAction).not.toHaveBeenCalled();

    fillForm();
    await act(async () => {});
    expect(run.disabled).toBe(false);
    expect(runAction).not.toHaveBeenCalled();
    expect(onOpenJob).not.toHaveBeenCalled();

    await press('Run');
    expect(runAction).toHaveBeenCalledTimes(1);
    expect(runAction).toHaveBeenCalledWith({
      pluginPath: PLUGIN,
      actionId: 'ship',
      repo: REPO,
      input: { note: 'v2', count: 3, dry: true },
    });
    expect(onOpenJob.mock.calls).toEqual([['job-9']]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  const pressOverlay = async () => {
    // Radix renders the overlay as the content's sibling in the portal, and
    // starts listening for outside presses one task after the dialog opens.
    // A primary-button press closes the dialog on the click that follows it.
    const overlay = dialog().previousElementSibling as HTMLElement;
    expect(overlay.dataset.state).toBe('open');
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    await act(async () => {
      fireEvent.pointerDown(overlay);
      fireEvent.click(overlay);
    });
  };
  it.each<[string, () => Promise<void>]>([
    ['Cancel', () => press('Cancel')],
    ['Escape', () => act(async () => void fireEvent.keyDown(dialog(), { key: 'Escape' }))],
    ['the overlay', pressOverlay],
  ])('calls nothing when the user closes the filled dialog with %s', async (_way, close) => {
    const { runAction, onOpenJob } = renderButton(FULL);
    await press('Ship it');
    fillForm();
    await act(async () => {});
    await close();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(runAction).not.toHaveBeenCalled();
    expect(onOpenJob).not.toHaveBeenCalled();
  });

  it('calls nothing when the user cancels, and opens again with an empty form', async () => {
    const { runAction, onOpenJob } = renderButton(FULL);
    await press('Ship it');
    fillForm();
    await press('Cancel');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(runAction).not.toHaveBeenCalled();
    expect(onOpenJob).not.toHaveBeenCalled();

    await press('Ship it');
    expect((within(dialog()).getByRole('textbox', { name: 'Release note' }) as HTMLInputElement).value).toBe('');
    expect(runAction).not.toHaveBeenCalled();
  });

  it('keeps Run disabled until the reply, and sends one request when Run is pressed twice', async () => {
    let answer: (reply: RunActionResult) => void = () => {};
    const { runAction, onOpenJob } = renderButton(FULL, { reply: new Promise((resolve) => (answer = resolve)) });
    await press('Ship it');
    fillForm();
    await act(async () => {});
    const run = within(dialog()).getByRole('button', { name: 'Run' }) as HTMLButtonElement;
    await act(async () => {
      fireEvent.click(run);
      fireEvent.click(run);
    });
    expect(runAction).toHaveBeenCalledTimes(1);
    expect(run.disabled).toBe(true);
    await act(async () => void fireEvent.click(run));
    expect(runAction).toHaveBeenCalledTimes(1);
    await act(async () => answer(started()));
    expect(runAction).toHaveBeenCalledTimes(1);
    expect(onOpenJob.mock.calls).toEqual([['job-9']]);
  });

  it('shows markup in the confirmation as literal text', async () => {
    renderButton({ id: 'ship', label: 'Ship it', confirm: '<b>x</b>' });
    await press('Ship it');
    expect(within(dialog()).getByText('<b>x</b>').tagName).toBe('P');
    expect(dialog().querySelector('b')).toBeNull();
  });
});

describe('the one action dialog', () => {
  const confirmParagraphs = () => dialog().querySelectorAll(':scope > p');

  it('holds the confirmation and one Run button for an action with a confirmation and no inputs', async () => {
    const { runAction } = renderButton({ id: 'ship', label: 'Ship it', confirm: 'Sure?' });
    await press('Ship it');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect([...confirmParagraphs()].map((p) => p.textContent)).toEqual(['Sure?']);
    expect(within(dialog()).queryByRole('group', { name: 'Action input' })).toBeNull();
    expect(within(dialog()).getAllByRole('button').map((button) => button.textContent)).toEqual(['Cancel', 'Run']);
    expect((within(dialog()).getByRole('button', { name: 'Run' }) as HTMLButtonElement).disabled).toBe(false);
    expect(runAction).not.toHaveBeenCalled();
  });

  it('holds the form and one Run button, with no confirmation paragraph, for an action with inputs only', async () => {
    const { confirm: _confirm, ...inputsOnly } = FULL;
    renderButton(inputsOnly);
    await press('Ship it');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(confirmParagraphs()).toHaveLength(0);
    expect(within(dialog()).getByRole('group', { name: 'Action input' })).toBeTruthy();
    expect(within(dialog()).getAllByRole('button').map((button) => button.textContent)).toEqual(['Cancel', 'Run']);
  });

  const MIXED: PluginActionDescriptor = {
    id: 'ship',
    label: 'Ship it',
    confirm: 'Ship it?',
    inputs: [
      { id: 'env', label: 'Environment', type: 'select', options: ['prod', 'staging'], default: 'staging' },
      { id: 'note', label: 'Release note', type: 'text' },
      { id: 'count', label: 'Replicas', type: 'number' },
    ],
  };

  function renderMixed() {
    const runAction = vi.fn(async (_request: RunActionRequest) => started());
    render(
      <PluginActionButton variant="secondary"
        pluginPath={PLUGIN}
        action={MIXED}
        repo={REPO}
        runAction={runAction}
        onOpenJob={() => {}}
        presetInput={{ count: 5 }}
      />,
    );
    return runAction;
  }

  it('puts the preset pairs between the confirmation and the form controls', async () => {
    renderMixed();
    await press('Ship it');
    const text = within(dialog()).getByText('Ship it?');
    const pairs = within(dialog()).getByRole('definition');
    const select = within(dialog()).getByRole('combobox', { name: 'Environment' });
    expect(pairs.textContent).toBe('5');
    expect(text.compareDocumentPosition(pairs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(pairs.compareDocumentPosition(select) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it('keeps Run disabled with a defaulted select and an empty text field, enables it once the text is filled, and sends input and presetInput apart', async () => {
    const runAction = renderMixed();
    await press('Ship it');
    expect(within(dialog()).getByRole('combobox', { name: 'Environment' }).textContent).toContain('staging');
    const run = within(dialog()).getByRole('button', { name: 'Run' }) as HTMLButtonElement;
    expect(run.disabled).toBe(true);
    await press('Run');
    expect(runAction).not.toHaveBeenCalled();

    const note = within(dialog()).getByRole('textbox', { name: 'Release note' });
    fireEvent.change(note, { target: { value: 'v2' } });
    fireEvent.blur(note);
    await act(async () => {});
    expect(run.disabled).toBe(false);
    await press('Run');
    expect(runAction.mock.calls).toEqual([
      [{ pluginPath: PLUGIN, actionId: 'ship', repo: REPO, input: { env: 'staging', note: 'v2' }, presetInput: { count: 5 } }],
    ]);
  });

  const duplicate: RunActionResult = { ok: false, kind: 'DUPLICATE', jobId: 'job-7', message: 'Already running.' };
  it.each<[string, RunActionResult, string]>([
    ['a job id', started('job-9'), 'job-9'],
    ['DUPLICATE', duplicate, 'job-7'],
  ])('closes and opens the job page on %s', async (_case, reply, jobId) => {
    const { runAction, onOpenJob } = renderButton(FULL, { reply });
    await press('Ship it');
    fillForm();
    await press('Run');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onOpenJob.mock.calls).toEqual([[jobId]]);
    expect(runAction).toHaveBeenCalledTimes(1);
  });

  // The rejected promise exists before Run is pressed, so it gets a catch at
  // once to keep Node from reporting it as unhandled. Awaiting it still rejects.
  const rejected = (): Promise<RunActionResult> => {
    const promise = Promise.reject(new Error('boom'));
    promise.catch(() => {});
    return promise;
  };
  const failed: Array<[string, () => RunActionResult | Promise<RunActionResult>, string]> = [
    ['STALE', () => ({ ok: false, kind: 'STALE', message: 'Gone.' }), 'STALE'],
    ['REFUSED', () => ({ ok: false, kind: 'REFUSED', message: 'No.' }), 'REFUSED'],
    ['FAILED', () => ({ ok: false, kind: 'FAILED', error: { ok: false, kind: 'EXIT', message: 'exit 2', stderr: '' } }), 'EXIT'],
    ['a rejected request', rejected, 'SPAWN'],
  ];
  it.each(failed)(
    'replaces the form with the error card for %s, as an action with no dialog shows it, and sends no second request',
    async (_case, reply, kind) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { runAction, onOpenJob } = renderButton(FULL, { reply: reply() });
      await press('Ship it');
      fillForm();
      await press('Run');
      expect(screen.getAllByRole('dialog')).toHaveLength(1);
      expect(within(dialog()).queryByRole('group', { name: 'Action input' })).toBeNull();
      expect(within(dialog()).queryByText('Ship the main branch to production?')).toBeNull();
      expect(within(dialog()).queryByRole('button', { name: 'Run' })).toBeNull();
      expect(within(dialog()).getByRole('group', { name: /Plugin/ }).dataset.kind).toBe(kind);
      await press('Close');
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(runAction).toHaveBeenCalledTimes(1);
      expect(onOpenJob).not.toHaveBeenCalled();
      cleanup();

      // The same reply to an action that runs on the press.
      renderButton({ id: 'ship', label: 'Ship it' }, { reply: reply() });
      await press('Ship it');
      expect(within(dialog()).getByRole('group', { name: /Plugin/ }).dataset.kind).toBe(kind);
      expect(within(dialog()).getAllByRole('button').map((button) => button.textContent)).toEqual(['Close']);
      error.mockRestore();
    },
  );

  it('closes and hands STALE to onStale when the caller gives one, sending no second request', async () => {
    const onStale = vi.fn();
    const runAction = vi.fn(async (): Promise<RunActionResult> => ({ ok: false, kind: 'STALE', message: 'Gone.' }));
    render(
      <PluginActionButton variant="secondary" pluginPath={PLUGIN} action={FULL} repo={REPO} runAction={runAction} onOpenJob={() => {}} onStale={onStale} />,
    );
    await press('Ship it');
    fillForm();
    await press('Run');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onStale.mock.calls).toEqual([[{ ok: false, kind: 'STALE', message: 'Gone.', stderr: '' }]]);
    expect(runAction).toHaveBeenCalledTimes(1);
  });
});

describe('a run target with preset input', () => {
  const renderPreset = (action: PluginActionDescriptor, presetInput: Record<string, string | number | boolean>) => {
    const runAction = vi.fn(async (_request: RunActionRequest) => started());
    render(
      <PluginActionButton variant="secondary"
        pluginPath={PLUGIN}
        action={action}
        repo={REPO}
        runAction={runAction}
        onOpenJob={() => {}}
        presetInput={presetInput}
      />,
    );
    return runAction;
  };

  it('shows preset fields as label and value text with no control, and the other fields as controls', async () => {
    const { confirm: _confirm, ...noConfirm } = FULL;
    renderPreset(noConfirm, { note: 'v1', count: 5 });
    await press('Ship it');
    const form = within(dialog());
    const pairs = dialog().querySelector('dl')!;
    expect([...pairs.querySelectorAll('dt')].map((term) => term.textContent)).toEqual(['Release note', 'Replicas']);
    expect([...pairs.querySelectorAll('dd')].map((value) => value.textContent)).toEqual(['v1', '5']);
    expect(pairs.querySelector('input, button, [role="combobox"]')).toBeNull();
    expect(form.queryByRole('textbox')).toBeNull();
    expect(form.queryByRole('spinbutton')).toBeNull();
    expect(form.getByRole('switch', { name: 'Dry run' })).toBeTruthy();
  });

  it('opens the dialog when every declared field is preset, and runs with an empty input', async () => {
    const action: PluginActionDescriptor = { id: 'ship', label: 'Ship it', inputs: [{ id: 'note', label: 'Release note', type: 'text' }] };
    const runAction = renderPreset(action, { note: 'v1' });
    await press('Ship it');
    expect(runAction).not.toHaveBeenCalled();
    expect(within(dialog()).getByText('v1')).toBeTruthy();
    const run = within(dialog()).getByRole('button', { name: 'Run' }) as HTMLButtonElement;
    expect(run.disabled).toBe(false);
    await press('Run');
    expect(runAction.mock.calls).toEqual([
      [{ pluginPath: PLUGIN, actionId: 'ship', repo: REPO, input: {}, presetInput: { note: 'v1' } }],
    ]);
  });

  it('opens the dialog for preset input on an action that declares no fields', async () => {
    const runAction = renderPreset({ id: 'ship', label: 'Ship it' }, {});
    await press('Ship it');
    expect(runAction).not.toHaveBeenCalled();
    await press('Run');
    expect(runAction.mock.calls).toEqual([[{ pluginPath: PLUGIN, actionId: 'ship', repo: REPO, input: {}, presetInput: {} }]]);
  });

  it('shows a preset value holding markup as literal text', async () => {
    const action: PluginActionDescriptor = { id: 'ship', label: 'Ship it', inputs: [{ id: 'note', label: 'Release note', type: 'text' }] };
    renderPreset(action, { note: '<b>x</b>' });
    await press('Ship it');
    expect(within(dialog()).getByText('<b>x</b>').tagName).toBe('DD');
    expect(dialog().querySelector('b')).toBeNull();
  });

  it('shows the confirmation and the preset pairs together, and keeps Run disabled until the other fields are filled', async () => {
    const runAction = renderPreset(FULL, { count: 5 });
    await press('Ship it');
    expect(within(dialog()).getByText('Ship the main branch to production?')).toBeTruthy();
    expect(within(dialog()).getByText('5')).toBeTruthy();
    const run = within(dialog()).getByRole('button', { name: 'Run' }) as HTMLButtonElement;
    expect(run.disabled).toBe(true);
    // The switch starts at false, so only the text field is left.
    const note = within(dialog()).getByRole('textbox', { name: 'Release note' });
    fireEvent.change(note, { target: { value: 'v2' } });
    fireEvent.blur(note);
    await act(async () => {});
    expect(run.disabled).toBe(false);
    await press('Run');
    expect(runAction).toHaveBeenCalledTimes(1);
  });

  it('closing the dialog sends nothing', async () => {
    const runAction = renderPreset(FULL, { count: 5 });
    await press('Ship it');
    await act(async () => void fireEvent.keyDown(dialog(), { key: 'Escape' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await press('Ship it');
    await press('Cancel');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(runAction).not.toHaveBeenCalled();
  });

  it('sends only the form values as input and the preset input unchanged, and leaves presetInput out when there is none', async () => {
    const runAction = vi.fn(async (_request: RunActionRequest) => started());
    // Holds a key the action does not declare: the renderer passes it on and main judges it.
    const presetInput = { count: 5, note: 'preset <b>note</b>', extra: 'kept' };
    const { rerender } = render(
      <PluginActionButton variant="secondary"
        pluginPath={PLUGIN}
        action={FULL}
        repo={REPO}
        runAction={runAction}
        onOpenJob={() => {}}
        presetInput={presetInput}
      />,
    );
    await press('Ship it');
    fireEvent.click(within(dialog()).getByRole('switch', { name: 'Dry run' }));
    await press('Run');
    expect(runAction.mock.calls).toEqual([
      [
        {
          pluginPath: PLUGIN,
          actionId: 'ship',
          repo: REPO,
          input: { dry: true },
          presetInput: { count: 5, note: 'preset <b>note</b>', extra: 'kept' },
        },
      ],
    ]);
    expect(runAction.mock.calls[0]![0].presetInput).toBe(presetInput);

    rerender(<PluginActionButton variant="secondary" pluginPath={PLUGIN} action={{ id: 'ship', label: 'Ship it' }} repo={REPO} runAction={runAction} onOpenJob={() => {}} />);
    await press('Ship it');
    expect(runAction.mock.calls[1]).toEqual([{ pluginPath: PLUGIN, actionId: 'ship', repo: REPO, input: {} }]);
    expect(Object.hasOwn(runAction.mock.calls[1]![0], 'presetInput')).toBe(false);
  });

  it('hands a STALE reply to onStale and closes the dialog, when the caller gives onStale', async () => {
    const onStale = vi.fn();
    const runAction = vi.fn(async (): Promise<RunActionResult> => ({ ok: false, kind: 'STALE', message: 'Gone.' }));
    render(
      <PluginActionButton variant="secondary"
        pluginPath={PLUGIN}
        action={{ id: 'ship', label: 'Ship it', confirm: 'Sure?' }}
        repo={REPO}
        runAction={runAction}
        onOpenJob={() => {}}
        onStale={onStale}
      />,
    );
    await press('Ship it');
    await press('Run');
    expect(onStale.mock.calls).toEqual([[{ ok: false, kind: 'STALE', message: 'Gone.', stderr: '' }]]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each(['NEEDS_REVIEW', 'REFUSED'] as const)('still shows %s in the dialog when the caller gives onStale', async (kind) => {
    const onStale = vi.fn();
    render(
      <PluginActionButton variant="secondary"
        pluginPath={PLUGIN}
        action={{ id: 'ship', label: 'Ship it' }}
        repo={REPO}
        runAction={async () => ({ ok: false, kind, message: 'No.' })}
        onOpenJob={() => {}}
        onStale={onStale}
      />,
    );
    await press('Ship it');
    expect(within(dialog()).getByRole('group', { name: /Plugin/ }).dataset.kind).toBe(kind);
    expect(onStale).not.toHaveBeenCalled();
  });
});

describe('a page target', () => {
  type PageReply = PluginRunResult<PluginStatus>;
  const shown: PageReply = { ok: true, value: { protocolVersion: 0, primitives: [] } };
  const stale: PageReply = { ok: false, kind: 'STALE', message: 'No such page.', stderr: '' };
  const exit: PageReply = { ok: false, kind: 'EXIT', message: 'exit 1', stderr: '' };

  it.each([
    { reply: 'a shown page', answer: async () => shown, reported: null },
    { reply: 'a failure other than STALE', answer: async () => exit, reported: null },
    { reply: 'STALE', answer: async () => stale, reported: stale },
    { reply: 'a rejection', answer: async () => Promise.reject(new Error('ipc')), reported: PAGE_REQUEST_FAILED },
  ])('asks for the page once with no dialog, and reports $reply only if it is STALE or a rejection', async ({ answer, reported }) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const openPage = vi.fn(answer);
    const onStale = vi.fn();
    render(<PluginActionButton variant="secondary" buttonLabel="See <b>detail</b>" openPage={openPage} onStale={onStale} />);
    const button = screen.getByRole('button', { name: 'See <b>detail</b>' });
    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(openPage).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onStale.mock.calls).toEqual(reported === null ? [] : [[reported]]);
    vi.restoreAllMocks();
  });
});

describe('form values the user leaves untouched', () => {
  type Inputs = NonNullable<PluginActionDescriptor['inputs']>;
  const action = (inputs: Inputs): PluginActionDescriptor => ({ id: 'ship', label: 'Ship it', inputs });

  it.each<[string, Inputs, Record<string, unknown> | null]>([
    ['a lone boolean', [{ id: 'dry', label: 'Dry run', type: 'boolean' }], { dry: false }],
    [
      'two booleans',
      [
        { id: 'dry', label: 'Dry run', type: 'boolean' },
        { id: 'force', label: 'Force', type: 'boolean' },
      ],
      { dry: false, force: false },
    ],
    // Only booleans get a starting value: text, number and select stay unset, so Run stays disabled.
    ['a boolean and a text', [{ id: 'dry', label: 'Dry run', type: 'boolean' }, { id: 'note', label: 'Note', type: 'text' }], null],
    ['a number', [{ id: 'count', label: 'Replicas', type: 'number' }], null],
    ['a select', [{ id: 'env', label: 'Environment', type: 'select', options: ['prod', 'staging'] }], null],
    [
      'a select with a default',
      [{ id: 'env', label: 'Environment', type: 'select', options: ['prod', 'staging'], default: 'staging' }],
      { env: 'staging' },
    ],
    // A default starts only its own field: the text field still blocks Run.
    [
      'a select with a default and a text',
      [
        { id: 'env', label: 'Environment', type: 'select', options: ['prod', 'staging'], default: 'staging' },
        { id: 'note', label: 'Note', type: 'text' },
      ],
      null,
    ],
  ])('with %s', async (_case, inputs, sent) => {
    const { runAction } = renderButton(action(inputs));
    await press('Ship it');
    const run = within(dialog()).getByRole('button', { name: 'Run' }) as HTMLButtonElement;
    expect(run.disabled).toBe(sent === null);
    await press('Run');
    if (sent === null) expect(runAction).not.toHaveBeenCalled();
    else expect(runAction).toHaveBeenCalledWith({ pluginPath: PLUGIN, actionId: 'ship', repo: REPO, input: sent });
  });

  it("starts a select's control at its default", async () => {
    renderButton(action([{ id: 'env', label: 'Environment', type: 'select', options: ['prod', 'staging'], default: 'staging' }]));
    await press('Ship it');
    expect(within(dialog()).getByRole('combobox', { name: 'Environment' }).textContent).toContain('staging');
  });

  const envSelect = () => within(dialog()).getByRole('combobox', { name: 'Environment' });

  it.each<{ kind: string; input: Inputs[number]; change(): Promise<void>; check(): void; sent: Record<string, unknown> }>([
    {
      kind: 'a boolean at false',
      input: { id: 'dry', label: 'Dry run', type: 'boolean' },
      change: async () => void fireEvent.click(within(dialog()).getByRole('switch', { name: 'Dry run' })),
      check: () => expect((within(dialog()).getByRole('switch', { name: 'Dry run' }) as HTMLInputElement).checked).toBe(false),
      sent: { dry: false },
    },
    {
      kind: 'a select at its default',
      input: { id: 'env', label: 'Environment', type: 'select', options: ['prod', 'staging'], default: 'staging' },
      change: async () => {
        await chooseOption(envSelect(), 'prod');
        expect(envSelect().textContent).toContain('prod');
      },
      check: () => expect(envSelect().textContent).toContain('staging'),
      sent: { env: 'staging' },
    },
  ])('starts $kind again after the user changes it and cancels', async ({ input, change, check, sent }) => {
    const { runAction } = renderButton(action([input]));
    await press('Ship it');
    await change();
    await press('Cancel');
    await press('Ship it');
    check();
    await press('Run');
    expect(runAction.mock.calls).toEqual([[{ pluginPath: PLUGIN, actionId: 'ship', repo: REPO, input: sent }]]);
  });

  // The preset input can change while the button stays mounted, so a field can
  // move from preset to form. It must still start at its default there.
  it.each<{ kind: string; input: Inputs[number]; preset: string | boolean; sent: Record<string, unknown> }>([
    { kind: 'a boolean', input: { id: 'dry', label: 'Dry run', type: 'boolean' }, preset: true, sent: { dry: false } },
    {
      kind: 'a select with a default',
      input: { id: 'env', label: 'Environment', type: 'select', options: ['prod', 'staging'], default: 'staging' },
      preset: 'prod',
      sent: { env: 'staging' },
    },
  ])('starts $kind at its starting value when the preset input stops filling it', async ({ input, preset, sent }) => {
    const runAction = vi.fn(async (_request: RunActionRequest) => started());
    const button = (presetInput: Record<string, string | boolean>) => (
      <PluginActionButton variant="secondary"
        pluginPath={PLUGIN}
        action={action([input])}
        repo={REPO}
        runAction={runAction}
        onOpenJob={() => {}}
        presetInput={presetInput}
      />
    );
    const { rerender } = render(button({ [input.id]: preset }));
    rerender(button({}));
    await press('Ship it');
    const run = within(dialog()).getByRole('button', { name: 'Run' }) as HTMLButtonElement;
    expect(run.disabled).toBe(false);
    await press('Run');
    expect(runAction.mock.calls).toEqual([[{ pluginPath: PLUGIN, actionId: 'ship', repo: REPO, input: sent, presetInput: {} }]]);
  });
});

describe('steps an action does not declare', () => {
  it('goes straight to the form when there is no confirmation', async () => {
    const { confirm: _confirm, ...noConfirm } = FULL;
    const { runAction } = renderButton(noConfirm);
    await press('Ship it');
    expect(within(dialog()).getByRole('textbox', { name: 'Release note' })).toBeTruthy();
    expect(runAction).not.toHaveBeenCalled();
  });

  const { confirm: _unused, ...INPUTS_ONLY } = FULL;
  it.each<[string, PluginActionDescriptor, () => void]>([
    ['inputs only', INPUTS_ONLY, fillForm],
    ['a confirmation only', { id: 'ship', label: 'Ship it', confirm: 'Sure?' }, () => {}],
    ['a confirmation and inputs', FULL, fillForm],
  ])('with %s, sends runAction and opens the job only after Run', async (_case, action, fill) => {
    const { runAction, onOpenJob } = renderButton(action);
    await press('Ship it');
    fill();
    await act(async () => {});
    expect(dialog()).toBeTruthy();
    expect(runAction).not.toHaveBeenCalled();
    expect(onOpenJob).not.toHaveBeenCalled();

    await press('Run');
    expect(runAction).toHaveBeenCalledTimes(1);
    expect(onOpenJob.mock.calls).toEqual([['job-9']]);
  });

  it('runs after the confirmation when there are no inputs, with an empty input', async () => {
    const { runAction } = renderButton({ id: 'ship', label: 'Ship it', confirm: 'Sure?' });
    await press('Ship it');
    expect(runAction).not.toHaveBeenCalled();
    await press('Run');
    expect(runAction).toHaveBeenCalledWith({ pluginPath: PLUGIN, actionId: 'ship', repo: REPO, input: {} });
  });

  it('runs on the press when there is neither, passing a null repo through', async () => {
    const { runAction } = renderButton({ id: 'ship', label: 'Ship it' }, { repo: null });
    await press('Ship it');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(runAction).toHaveBeenCalledWith({ pluginPath: PLUGIN, actionId: 'ship', repo: null, input: {} });
  });
});

describe('replies', () => {
  const duplicate: RunActionResult = { ok: false, kind: 'DUPLICATE', jobId: 'job-7', message: 'Already running.' };

  it('opens the existing job on DUPLICATE, starts nothing and sends no second request', async () => {
    const store = createJobsStore(null);
    const { runAction, onOpenJob } = renderButton(FULL, { reply: duplicate, store });
    await press('Ship it');
    fillForm();
    await press('Run');

    expect(onOpenJob.mock.calls).toEqual([['job-7']]);
    await act(async () => {});
    expect(runAction).toHaveBeenCalledTimes(1);
    expect(store.getState().jobs.size).toBe(0);
    expect(screen.queryByRole('dialog')).toBeNull();
    // The action's own button stays, for a run with other input.
    expect(screen.queryByRole('button', { name: 'Open Ship it' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Ship it' })).toBeTruthy();
  });

  it('adds a started job to the jobs store, closes the dialog, and only then opens the job', async () => {
    const store = createJobsStore(null);
    const runReplied = vi.spyOn(store, 'runReplied');
    const { onOpenJob } = renderButton({ id: 'ship', label: 'Ship it', confirm: 'Sure?' }, { store });
    await press('Ship it');
    expect(onOpenJob).not.toHaveBeenCalled();
    await press('Run');
    expect(runReplied.mock.calls).toEqual([[started()]]);
    expect(onOpenJob.mock.calls).toEqual([['job-9']]);
    expect(runReplied.mock.invocationCallOrder[0]!).toBeLessThan(onOpenJob.mock.invocationCallOrder[0]!);
    expect([...store.getState().jobs.values()].map((entry) => entry.job.jobId)).toEqual(['job-9']);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens a started job with no jobs store too', async () => {
    const { onOpenJob } = renderButton({ id: 'ship', label: 'Ship it' });
    await press('Ship it');
    expect(onOpenJob.mock.calls).toEqual([['job-9']]);
  });

  it.each(['STALE', 'NEEDS_REVIEW', 'REFUSED'] as const)('shows the error card for %s and opens no job', async (kind) => {
    const { onOpenJob } = renderButton({ id: 'ship', label: 'Ship it' }, { reply: { ok: false, kind, message: `${kind} <b>text</b>` } });
    await press('Ship it');
    const card = within(dialog()).getByRole('group', { name: /Plugin/ });
    expect(card.dataset.kind).toBe(kind);
    expect(within(card).getByText(`${kind} <b>text</b>`)).toBeTruthy();
    await press('Close');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Ship it' })).toBeTruthy();
    expect(onOpenJob).not.toHaveBeenCalled();
  });

  it("shows the plugin's own error for FAILED and opens no job", async () => {
    const { onOpenJob } = renderButton(
      { id: 'ship', label: 'Ship it' },
      { reply: { ok: false, kind: 'FAILED', error: { ok: false, kind: 'EXIT', message: 'exit 2', stderr: 'boom' } } },
    );
    await press('Ship it');
    expect(within(dialog()).getByRole('group', { name: 'Plugin exited with an error' }).dataset.kind).toBe('EXIT');
    expect(onOpenJob).not.toHaveBeenCalled();
  });

  it('shows an error card when the request itself fails, and opens no job', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { onOpenJob } = renderButton({ id: 'ship', label: 'Ship it' }, { reply: Promise.reject(new Error('ipc')) });
    await press('Ship it');
    expect(within(dialog()).getByText('The app could not ask for the action to start. Try again.')).toBeTruthy();
    expect(onOpenJob).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

describe('a reply that arrives after the button unmounted', () => {
  function renderDeferred(onStale?: () => void) {
    let answer: (reply: RunActionResult) => void = () => {};
    let fail: (error: Error) => void = () => {};
    const runAction = vi.fn(
      (_request: RunActionRequest) =>
        new Promise<RunActionResult>((resolve, reject) => {
          answer = resolve;
          fail = reject;
        }),
    );
    const onOpenJob = vi.fn();
    const store = createJobsStore(null);
    const { unmount } = render(
      <JobsStoreProvider value={store}>
        <PluginActionButton variant="secondary"
          pluginPath={PLUGIN}
          action={{ id: 'ship', label: 'Ship it' }}
          repo={REPO}
          runAction={runAction}
          onOpenJob={onOpenJob}
          {...(onStale === undefined ? {} : { onStale })}
        />
      </JobsStoreProvider>,
    );
    return { runAction, onOpenJob, store, unmount, answer: (reply: RunActionResult) => answer(reply), fail: (error: Error) => fail(error) };
  }

  it('still adds a started job to the store, and opens nothing', async () => {
    const { runAction, onOpenJob, store, unmount, answer } = renderDeferred();
    await press('Ship it');
    expect(runAction).toHaveBeenCalledTimes(1);
    unmount();
    await act(async () => answer(started()));
    expect([...store.getState().jobs.values()].map((entry) => entry.job.jobId)).toEqual(['job-9']);
    expect(onOpenJob).not.toHaveBeenCalled();
  });

  it.each<[string, RunActionResult]>([
    ['DUPLICATE', { ok: false, kind: 'DUPLICATE', jobId: 'job-7', message: 'Already running.' }],
    ['STALE', { ok: false, kind: 'STALE', message: 'Gone.' }],
  ])('opens nothing and reports nothing for %s', async (_kind, reply) => {
    const onStale = vi.fn();
    const { onOpenJob, store, unmount, answer } = renderDeferred(onStale);
    await press('Ship it');
    unmount();
    await act(async () => answer(reply));
    expect(onOpenJob).not.toHaveBeenCalled();
    expect(onStale).not.toHaveBeenCalled();
    expect(store.getState().jobs.size).toBe(0);
  });

  it('opens nothing when the request rejects', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { onOpenJob, unmount, fail } = renderDeferred();
    await press('Ship it');
    unmount();
    await act(async () => fail(new Error('ipc')));
    expect(onOpenJob).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    error.mockRestore();
  });

  it('opens the job when the button stays mounted under StrictMode', async () => {
    const runAction = vi.fn(async (_request: RunActionRequest) => started());
    const onOpenJob = vi.fn();
    render(
      <StrictMode>
        <PluginActionButton variant="secondary" pluginPath={PLUGIN} action={{ id: 'ship', label: 'Ship it' }} repo={REPO} runAction={runAction} onOpenJob={onOpenJob} />
      </StrictMode>,
    );
    await press('Ship it');
    expect(onOpenJob.mock.calls).toEqual([['job-9']]);
  });
});

describe('an action with no inputs that already has a job', () => {
  const NO_INPUT: PluginActionDescriptor = { id: 'ship', label: 'Ship it', confirm: 'Sure?' };
  const storeWith = (...records: PluginJobRecord[]) => createJobsStore(null, jobsLoaded(initialJobsState, records));

  it.each<[PluginJobState, string | null]>([
    ['running', REPO],
    ['waiting', REPO],
    ['running', null],
    ['waiting', null],
  ])('renders Open in place of its button for a %s job on repo %s', async (state, repo) => {
    const store = storeWith(record({ state, repo }));
    const { runAction, onOpenJob } = renderButton(NO_INPUT, { store, repo });
    expect(screen.queryByRole('button', { name: 'Ship it' })).toBeNull();
    await press('Open Ship it');
    expect(onOpenJob).toHaveBeenCalledWith('job-1');
    expect(runAction).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each<[string, Partial<PluginJobRecord>]>([
    ['a finished job', { state: 'done' }],
    ['a cancelling job', { state: 'cancelling' }],
    ['another repo', { repo: '/repos/other' }],
    ['no repo', { repo: null }],
    ['another action', { actionId: 'other' }],
    ['another plugin', { pluginPath: '/plugins/other' }],
  ])('keeps its button for a job on %s', (_case, overrides) => {
    renderButton(NO_INPUT, { store: storeWith(record(overrides)) });
    expect(screen.getByRole('button', { name: 'Ship it' })).toBeTruthy();
  });

  it('keeps its button when the action has inputs, even with a running job', () => {
    renderButton(FULL, { store: storeWith(record()) });
    expect(screen.getByRole('button', { name: 'Ship it' })).toBeTruthy();
  });

  it('switches to Open when the store learns of a job, without a provider change', async () => {
    const store = createJobsStore(null);
    renderButton(NO_INPUT, { store });
    await act(async () => store.runReplied(started('job-3')));
    expect(screen.getByRole('button', { name: 'Open Ship it' })).toBeTruthy();
  });

  it('activeJobFor finds only running and waiting jobs of the same plugin, action and repo', () => {
    const jobs = jobsLoaded(initialJobsState, [record({ jobId: 'a', state: 'done' }), record({ jobId: 'b', state: 'waiting' })]);
    expect(activeJobFor(jobs, PLUGIN, 'ship', REPO)).toBe('b');
    expect(activeJobFor(jobs, PLUGIN, 'ship', null)).toBeNull();
  });
});

/** The class names a `Button` in `variant` and `size` renders with, from a container outside the document. */
function buttonClasses(variant: ButtonProps['variant'], size?: ButtonProps['size']): string[] {
  const { container, unmount } = render(
    size === undefined ? <Button variant={variant}>x</Button> : <Button variant={variant} size={size}>x</Button>,
    { container: document.createElement('div') },
  );
  const classes = container.querySelector('button')!.className.split(' ');
  unmount();
  return classes;
}

describe('the action dialog buttons', () => {
  it('draws Run as the only primary Button, beside a secondary Cancel', async () => {
    renderButton(FULL);
    await press('Ship it');
    const classes = (name: string) => within(dialog()).getByRole('button', { name }).className.split(' ');
    expect(classes('Run')).toEqual(expect.arrayContaining(buttonClasses('primary')));
    expect(classes('Cancel')).toEqual(expect.arrayContaining(buttonClasses('secondary')));
    expect(classes('Cancel')).not.toEqual(expect.arrayContaining(buttonClasses('primary')));
  });
});

describe('inCardSlot', () => {
  const NO_INPUT: PluginActionDescriptor = { id: 'ship', label: 'Ship it' };
  const attributes = (button: HTMLElement) => ({
    type: button.getAttribute('type'),
    title: button.getAttribute('title'),
    ariaLabel: button.getAttribute('aria-label'),
    disabled: (button as HTMLButtonElement).disabled,
    text: button.textContent,
  });

  /** Renders `element` alone and returns its button's attributes, `data-variant` and classes. */
  function shown(element: ReactNode, name: string) {
    render(element);
    const button = screen.getByRole('button', { name });
    const result = {
      attributes: attributes(button),
      variant: button.getAttribute('data-variant'),
      className: button.className,
      classes: button.className.split(' '),
    };
    cleanup();
    return result;
  }

  it('renders a page target as SlotActionButton in the slot and as a Button in its variant without it', () => {
    const page = { buttonLabel: 'Details', openPage: async () => null, onStale: () => {} };
    const slot = shown(<PluginActionButton {...page} inCardSlot />, 'Details');
    const plain = shown(<PluginActionButton {...page} variant="secondary" />, 'Details');
    const small = shown(<PluginActionButton {...page} variant="quiet" size="small" />, 'Details');
    expect(slot.className).toBe(slotLinkClassName());
    expect(slot.variant).toBeNull();
    expect(plain.classes).toEqual(expect.arrayContaining(buttonClasses('secondary')));
    expect(plain.classes).not.toEqual(expect.arrayContaining(buttonClasses('primary')));
    expect(small.classes).toEqual(expect.arrayContaining(buttonClasses('quiet', 'small')));
    expect(plain.variant).toBe('secondary');
    expect(small.variant).toBe('quiet');
    expect(slot.attributes).toEqual(plain.attributes);
    expect(plain.attributes).toEqual({ type: 'button', title: 'Details', ariaLabel: null, disabled: false, text: 'Details' });
  });

  it('renders a run target as SlotActionButton in the slot and as a Button in its variant without it', () => {
    const run = {
      pluginPath: PLUGIN,
      action: NO_INPUT,
      buttonLabel: 'Ship',
      repo: REPO,
      runAction: async () => started(),
      onOpenJob: () => {},
    };
    const slot = shown(<PluginActionButton {...run} inCardSlot />, 'Ship');
    const plain = shown(<PluginActionButton {...run} variant="primary" />, 'Ship');
    const small = shown(<PluginActionButton {...run} variant="quiet" size="small" />, 'Ship');
    expect(slot.className).toBe(slotLinkClassName());
    expect(plain.classes).toEqual(expect.arrayContaining(buttonClasses('primary')));
    expect(plain.classes).not.toEqual(expect.arrayContaining(buttonClasses('primary', 'small')));
    expect(small.classes).toEqual(expect.arrayContaining(buttonClasses('quiet', 'small')));
    expect(plain.variant).toBe('primary');
    expect(small.variant).toBe('quiet');
    expect(slot.attributes).toEqual(plain.attributes);
    expect(plain.attributes).toEqual({ type: 'button', title: 'Ship', ariaLabel: null, disabled: false, text: 'Ship' });
  });

  it('renders Open as SlotActionButton in the slot and as a Button in its variant without it', async () => {
    const store = createJobsStore(null, jobsLoaded(initialJobsState, [record()]));
    const onOpenJob = vi.fn();
    const run = { pluginPath: PLUGIN, action: NO_INPUT, repo: REPO, runAction: async () => started(), onOpenJob };
    const slot = shown(
      <JobsStoreProvider value={store}>
        <PluginActionButton {...run} inCardSlot />
      </JobsStoreProvider>,
      'Open Ship it',
    );
    const plain = shown(
      <JobsStoreProvider value={store}>
        <PluginActionButton {...run} variant="secondary" />
      </JobsStoreProvider>,
      'Open Ship it',
    );
    const small = shown(
      <JobsStoreProvider value={store}>
        <PluginActionButton {...run} variant="quiet" size="small" />
      </JobsStoreProvider>,
      'Open Ship it',
    );
    expect(slot.className).toBe(slotLinkClassName());
    expect(plain.classes).toEqual(expect.arrayContaining(buttonClasses('secondary')));
    expect(plain.classes).not.toEqual(expect.arrayContaining(buttonClasses('secondary', 'small')));
    expect(small.classes).toEqual(expect.arrayContaining(buttonClasses('quiet', 'small')));
    expect(plain.variant).toBe('secondary');
    expect(small.variant).toBe('quiet');
    expect(slot.attributes).toEqual(plain.attributes);
    expect(plain.attributes).toEqual({ type: 'button', title: 'Ship it', ariaLabel: 'Open Ship it', disabled: false, text: 'Open' });

    render(
      <JobsStoreProvider value={store}>
        <PluginActionButton pluginPath={PLUGIN} action={NO_INPUT} repo={REPO} runAction={async () => started()} onOpenJob={onOpenJob} inCardSlot />
      </JobsStoreProvider>,
    );
    await press('Open Ship it');
    expect(onOpenJob).toHaveBeenCalledWith('job-1');
  });

  it('disables the slot look run button while its run is in flight, as without inCardSlot', async () => {
    let reply!: (result: RunActionResult) => void;
    const runAction = vi.fn(() => new Promise<RunActionResult>((resolve) => (reply = resolve)));
    render(
      <PluginActionButton pluginPath={PLUGIN} action={NO_INPUT} repo={REPO} runAction={runAction} onOpenJob={() => {}} inCardSlot />,
    );
    await press('Ship it');
    expect(runAction).toHaveBeenCalledTimes(1);
    expect((screen.getByRole('button', { name: 'Ship it' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => reply(started()));
  });
});

describe('the repo.card slot', () => {
  const SHIP: PluginAction = { id: 'ship', label: 'Declared label', scope: 'repo', confirm: 'Ship <i>now</i>?' };
  const status = (actions: NonNullable<PluginStatus['actions']>): PluginStatus => ({
    protocolVersion: 0,
    primitives: [{ type: 'badge', label: 'OK', tone: 'success' }],
    actions,
  });

  function stateWith(actions: NonNullable<PluginStatus['actions']>, declared: PluginAction[] = [SHIP]) {
    let state = setContributions(initialPluginState, [
      {
        path: PLUGIN,
        contributions: [
          { kind: 'repo.card', id: 'card', view: 'card' },
          { kind: 'repo.page', id: 'detail', view: 'detail' },
        ],
        actions: declared,
      },
    ]);
    state = scanStarted(state, 1);
    return applyResult(state, {
      scanId: 1,
      pluginPath: PLUGIN,
      viewId: 'card',
      repoRealpath: REPO,
      result: { ok: true, value: status(actions) },
    });
  }

  function renderSlot(state: ReturnType<typeof stateWith>, extra: { withRun?: boolean } = {}) {
    const openPage = vi.fn();
    const openJob = vi.fn();
    const runAction = vi.fn(async (_request: RunActionRequest) => started());
    const wrap = (children: ReactNode) => (
      <PluginCardProvider
        value={{ state, openPage, ...(extra.withRun === false ? {} : { runAction, openJob }) }}
      >
        {children}
      </PluginCardProvider>
    );
    render(wrap(<PluginCardSlot repoRealpath={REPO} loading={false} now={new Date('2026-12-07T00:00:00Z')} />));
    return { openPage, openJob, runAction, slot: screen.getByTestId('plugin-card-slot') };
  }

  it('runs a { run } card action through the action button, and a page action still opens its page', async () => {
    const { openPage, runAction, slot } = renderSlot(
      stateWith([
        { label: 'Details', target: { page: 'detail' } },
        { label: 'Ship', target: { run: 'ship' } },
      ]),
    );

    await act(async () => void fireEvent.click(within(slot).getByRole('button', { name: 'Details' })));
    expect(openPage).toHaveBeenCalledWith(PLUGIN, 'detail', REPO);
    expect(runAction).not.toHaveBeenCalled();

    await act(async () => void fireEvent.click(within(slot).getByRole('button', { name: 'Ship' })));
    expect(openPage).toHaveBeenCalledTimes(1);
    // The declared confirmation shows first, as text, under the declared label
    // the user saw on the review screen rather than the card label.
    expect(within(dialog()).getByText('Ship <i>now</i>?')).toBeTruthy();
    expect(within(dialog()).getByRole('heading', { name: 'Declared label' })).toBeTruthy();
    expect(within(dialog()).queryByText('Ship')).toBeNull();
    expect(runAction).not.toHaveBeenCalled();
    await press('Run');
    expect(runAction).toHaveBeenCalledWith({ pluginPath: PLUGIN, actionId: 'ship', repo: REPO, input: {} });
  });

  it("passes Open on a waiting job to openJob with the plugin's path", async () => {
    const openJob = vi.fn();
    // A waiting job with no open decision yet leaves the slot to the badge;
    // a running job or a job at a decision would take the slot itself.
    const store = createJobsStore(null, jobsLoaded(initialJobsState, [record({ state: 'waiting' })]));
    render(
      <JobsStoreProvider value={store}>
        <PluginCardProvider
          value={{
            state: stateWith([{ label: 'Ship', target: { run: 'ship' } }]),
            openPage: () => {},
            runAction: async () => started(),
            openJob,
          }}
        >
          <PluginCardSlot repoRealpath={REPO} loading={false} now={new Date()} />
        </PluginCardProvider>
      </JobsStoreProvider>,
    );
    // Open names the declared label, not the status output's card label.
    expect(screen.queryByRole('button', { name: 'Open Ship' })).toBeNull();
    await press('Open Declared label');
    expect(openJob).toHaveBeenCalledWith(PLUGIN, 'job-1');
  });

  it('leaves out a run action the latest describe no longer declares, or when the slot has no runAction', () => {
    const actions: NonNullable<PluginStatus['actions']> = [
      { label: 'Details', target: { page: 'detail' } },
      { label: 'Ship', target: { run: 'ship' } },
    ];
    const { slot } = renderSlot(stateWith(actions, []));
    expect(within(slot).queryByRole('button', { name: 'Ship' })).toBeNull();
    expect(within(slot).getByRole('button', { name: 'Details' })).toBeTruthy();
    cleanup();

    const second = renderSlot(stateWith(actions), { withRun: false });
    expect(within(second.slot).queryByRole('button', { name: 'Ship' })).toBeNull();
  });

  it('forgets declared actions when the user disables the plugin', () => {
    const state = stateWith([]);
    expect(state.actions.get(PLUGIN)).toEqual([SHIP]);
    expect(pluginDisabledInSettings(state, PLUGIN).actions.has(PLUGIN)).toBe(false);
    expect(setContributions(state, [{ path: PLUGIN, contributions: [] }]).actions.has(PLUGIN)).toBe(false);
  });
});

describe('plugins:contributions', () => {
  const plugin: PluginRecord = {
    path: PLUGIN,
    kind: 'executable',
    enabled: true,
    approvedHashes: { command: 'a'.repeat(64) },
    protocolVersion: 1,
  };

  type Source = 'resolveDescribe' | 'nextDescribe during a scan';

  // Hands `describe` to pluginContributions through one source; the other holds nothing.
  const contributionsFor = (describe: PluginDescribe, source: Source = 'resolveDescribe') =>
    pluginContributions({
      listPlugins: () => [plugin],
      runner: {
        nextDescribe: () => ({
          settled: source === 'nextDescribe during a scan' ? Promise.resolve(describe) : new Promise(() => {}),
          cancel: () => {},
        }),
      },
      registry: {
        resolveDescribe: () =>
          source === 'resolveDescribe' ? { ok: true, describe } : { ok: false, kind: 'STALE', message: 'No describe.' },
      },
      runningScan: () => (source === 'nextDescribe during a scan' ? new Promise(() => {}) : null),
    });

  const contributions = [{ kind: 'repo.card', id: 'card', view: 'card' }];
  const actions: PluginAction[] = [{ id: 'ship', label: 'Ship', scope: 'repo' }];

  it.each<Source>(['resolveDescribe', 'nextDescribe during a scan'])(
    "sends a version 1 describe's actions with its contributions when it comes from %s",
    async (source) => {
      await expect(contributionsFor({ contributions, actions }, source)).resolves.toEqual([
        { path: PLUGIN, contributions, actions },
      ]);
      const [withoutActions] = await contributionsFor({ contributions }, source);
      expect(withoutActions).toEqual({ path: PLUGIN, contributions });
    },
  );
});
