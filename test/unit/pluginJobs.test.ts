// Drives the job channels of `pluginIpc.ts` through a fake `ipcMain`. The job
// pool is a mock that records every call, so a test sees exactly what would
// spawn. The poller is the real one on fake timers. `runAction` cases use the
// real jobStore in a temp folder, for its duplicate check; the other cases use
// an in-memory store, so each poll step is a microtask the fake clock flushes.

import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createJobStore, type EventBatch, type JobKey, type JobRecord, type JobState } from '../../src/main/persistence/jobStore';
import { jobCallArgs } from '../../src/main/plugins/jobCallArgs';
import { HIDDEN_POLL_MS, JobPoller, VISIBLE_POLL_MS } from '../../src/main/plugins/jobPoller';
import type { JobCall, JobCallContext } from '../../src/main/plugins/jobPool';
import {
  inputFitsAction,
  jobUpdateSender,
  registerPluginIpc,
  registerPluginJobIpc,
  type PluginIpcDeps,
  type PluginJobIpcDeps,
} from '../../src/main/plugins/pluginIpc';
import type { PluginRegistry, ResolvedDescribe } from '../../src/main/plugins/registry';
import type { ScannedRepo } from '../../src/main/scannedRepos';
import { createPool } from '../../src/main/scan/pool';
import {
  IPC_CHANNELS,
  type JobHistoryEntry,
  type PluginAction,
  type PluginDescribe,
  type PluginJobEvent,
  type PluginJobUpdate,
  type PluginRecord,
  type PluginRunResult,
} from '../../src/shared/types';

const PLUGIN = '/plugins/jobs';
const REPO = '/repos/app';

const ACTIONS: PluginAction[] = [
  {
    id: 'build',
    label: 'Build',
    scope: 'repo',
    cancellable: true,
    inputs: [
      { id: 'label', label: 'Label', type: 'text' },
      { id: 'count', label: 'Count', type: 'number' },
    ],
  },
  // Declares `acceptsText`, which the message check must never read.
  { id: 'global', label: 'Global', scope: 'none', acceptsText: true },
  { id: 'fixed', label: 'Fixed', scope: 'repo' },
];
const DESCRIBE: PluginDescribe = { contributions: [], actions: ACTIONS };

const DECISION = {
  type: 'decision',
  id: 'gate',
  title: 'Merge?',
  summary: '',
  options: [
    { id: 'merge', label: 'Merge' },
    { id: 'revise', label: 'Revise' },
  ],
  requiresNotes: ['revise'],
};

const plugin = (changes: Partial<PluginRecord> = {}): PluginRecord => ({
  path: PLUGIN,
  kind: 'executable',
  enabled: true,
  approvedHashes: { command: 'abc' },
  protocolVersion: 1,
  ...changes,
});

const job = (jobId: string, state: JobState, changes: Partial<JobRecord> = {}): JobRecord => ({
  pluginPath: PLUGIN,
  jobId,
  actionId: 'build',
  input: { label: 'x', count: 1 },
  repo: REPO,
  startedAt: '2026-01-01T00:00:00.000Z',
  state,
  history: { entries: [], dropped: 0 },
  lastOpenedAt: null,
  ...changes,
});

const KEY: JobKey = { pluginPath: PLUGIN, jobId: 'job-1' };
/** The app clock every handler and the poller read. */
const NOW = 1_767_000_000_000;

const event = (seq: number, kind: PluginJobEvent['kind'], extra: Record<string, unknown> = {}): PluginJobEvent => ({
  seq,
  time: '2026-01-01T00:00:00Z',
  jobId: 'job-1',
  kind,
  ...(kind === 'progress' ? { phase: 'work' } : {}),
  ...extra,
});

const k = (key: JobKey): string => `${key.pluginPath}\n${key.jobId}`;

const FINISHED: readonly JobState[] = ['done', 'failed', 'cancelled'];

/** An in-memory jobStore. It has no `startJob`; the `runAction` cases use the real store. */
function memoryStore(records: JobRecord[]) {
  const stored = new Map(records.map((record) => [k(record), { ...record }]));
  return {
    stored,
    listJobs: vi.fn(async () => [...stored.values()].map((record) => ({ ...record }))),
    getJob: vi.fn(async (key: JobKey) => {
      const record = stored.get(k(key));
      return record === undefined ? ('STALE' as const) : { ...record };
    }),
    startJob: vi.fn(async () => {
      throw new Error('This test store starts no jobs.');
    }),
    setState: vi.fn(async (key: JobKey, state: JobState) => {
      const record = stored.get(k(key));
      if (record === undefined) return 'STALE' as const;
      record.state = state;
      return 'OK' as const;
    }),
    // The same rule as the real store's, which `jobStore.test.ts` checks.
    setStateIfActive: vi.fn(async (key: JobKey, state: JobState) => {
      const record = stored.get(k(key));
      if (record === undefined) return 'STALE' as const;
      if (FINISHED.includes(record.state)) return 'FINISHED' as const;
      record.state = state;
      return 'OK' as const;
    }),
    applyEventBatch: vi.fn(async (key: JobKey, { entries, ...fields }: EventBatch) => {
      const record = stored.get(k(key));
      if (record === undefined) return 'STALE' as const;
      Object.assign(record, fields, { history: { ...record.history, entries: [...record.history.entries, ...entries] } });
      return 'OK' as const;
    }),
    appendHistory: vi.fn(async (key: JobKey, entries: readonly JobHistoryEntry[]) => {
      const record = stored.get(k(key));
      if (record === undefined) return 'STALE' as const;
      record.history = { ...record.history, entries: [...record.history.entries, ...entries] };
      return 'OK' as const;
    }),
    markOpened: vi.fn(async (key: JobKey, at: number) => {
      const record = stored.get(k(key));
      if (record === undefined) return 'STALE' as const;
      record.lastOpenedAt = at;
      return 'OK' as const;
    }),
  };
}

/** The History entries stored for `key` in the in-memory store. */
const historyOf = (t: { memory: ReturnType<typeof memoryStore> }, key: JobKey = KEY) => t.memory.stored.get(k(key))?.history.entries;

type Respond = (call: JobCall) => PluginRunResult<unknown> | Promise<PluginRunResult<unknown>>;

const defaultRespond: Respond = (call) => {
  switch (call.verb) {
    case 'run':
      return { ok: true, value: { protocolVersion: 1, jobId: 'job-1' } };
    case 'events':
      return { ok: true, value: [] };
    case 'cancel':
      return { ok: true, value: { protocolVersion: 1, state: 'cancelling' } };
    default:
      return { ok: true, value: { protocolVersion: 1 } };
  }
};

let tempDir: string | null = null;

interface Setup {
  records?: JobRecord[];
  plugins?: PluginRecord[];
  describe?: PluginDescribe | null;
  /** Use the real jobStore in a temp folder in place of the in-memory one. */
  realStore?: boolean;
  respond?: Respond;
}

function setup(options: Setup = {}) {
  const memory = memoryStore(options.records ?? []);
  if (options.realStore === true) tempDir = mkdtempSync(path.join(os.tmpdir(), 'plugin-jobs-'));
  const jobStore = tempDir !== null && options.realStore === true ? createJobStore({ userDataDir: tempDir }) : memory;
  const plugins = options.plugins ?? [plugin()];
  let respond = options.respond ?? defaultRespond;
  const submitJobCall = vi.fn(async (_record: PluginRecord, call: JobCall, _context: JobCallContext) => respond(call));
  const jobPool = { submitJobCall } as unknown as PluginJobIpcDeps['jobPool'];
  const store = { get: () => ({ plugins }), updatePlugin: vi.fn() };
  const getStore = (() => store) as unknown as PluginJobIpcDeps['getStore'];
  let describe = options.describe === undefined ? DESCRIBE : options.describe;
  const resolveDescribe = vi.fn(
    (_pluginPath: string): ResolvedDescribe =>
      describe === null ? { ok: false, kind: 'STALE', message: 'No describe this session.' } : { ok: true, describe },
  );
  const updates: PluginJobUpdate[] = [];
  const order: string[] = [];
  const sendJobUpdate = vi.fn((update: PluginJobUpdate) => {
    order.push(`send:${update.type}`);
    updates.push(update);
  });
  const poller = new JobPoller({ jobPool, jobStore, plugins: { getStore, resolveDescribe }, onUpdate: sendJobUpdate, now: () => NOW });
  const resume = vi.spyOn(poller, 'resume');
  const setVisibleJobs = vi.spyOn(poller, 'setVisibleJobs');
  const scannedRepos = { get: vi.fn((realpath: unknown) => (realpath === REPO ? ({} as ScannedRepo) : undefined)) };
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  registerPluginJobIpc({
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
    getStore,
    resolveDescribe,
    scannedRepos,
    jobStore,
    jobPool,
    jobPoller: poller,
    sendJobUpdate,
    now: () => NOW,
  });
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
  const calls = (verb?: JobCall['verb']) =>
    submitJobCall.mock.calls.map(([, call]) => call).filter((call) => verb === undefined || call.verb === verb);
  return {
    memory,
    jobStore,
    plugins,
    store,
    poller,
    resume,
    setVisibleJobs,
    submitJobCall,
    updates,
    order,
    handlers,
    invoke,
    calls,
    setRespond: (next: Respond) => (respond = next),
    setDescribe: (next: PluginDescribe | null) => (describe = next),
  };
}

type T = ReturnType<typeof setup>;

/** Polls the running `job-1` once, which returns its decision, so the record turns `waiting`. */
async function waitingJob(records: JobRecord[] = [job('job-1', 'running')], extra: Setup = {}): Promise<T> {
  const t = setup({ records, ...extra });
  t.setRespond((call) => (call.verb === 'events' ? { ok: true, value: [event(1, 'decision', { decision: DECISION })] } : defaultRespond(call)));
  await t.poller.start();
  await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
  expect(t.memory.stored.get(k(KEY))?.state).toBe('waiting');
  t.setRespond(defaultRespond);
  t.submitJobCall.mockClear();
  t.resume.mockClear();
  t.updates.length = 0;
  t.order.length = 0;
  return t;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  if (tempDir !== null) rmSync(tempDir, { recursive: true, force: true });
  tempDir = null;
});

const STALE = { ok: false, kind: 'STALE' };
const REFUSED = { ok: false, kind: 'REFUSED' };
const NEEDS_REVIEW = { ok: false, kind: 'NEEDS_REVIEW' };
const BUILD_REQUEST = { pluginPath: PLUGIN, actionId: 'build', repo: REPO, input: { label: 'x', count: 1 } };

describe('runAction checks the plugin first (ADR-0047 clause 8, ADR-0055 clause 7)', () => {
  it.each([
    ['is not stored', []],
    ['is not enabled', [plugin({ enabled: false })]],
    ['has no approved hashes', [plugin({ approvedHashes: null })]],
    ['is protocol version 0', [plugin({ protocolVersion: 0 })]],
  ])('returns NEEDS_REVIEW and spawns nothing when the plugin %s', async (_, plugins: PluginRecord[]) => {
    const t = setup({ plugins, realStore: true });
    await expect(t.invoke(IPC_CHANNELS.pluginRunAction, BUILD_REQUEST)).resolves.toMatchObject(NEEDS_REVIEW);
    expect(t.calls()).toEqual([]);
    expect(await t.jobStore.listJobs()).toEqual([]);
  });
});

describe('runAction returns STALE and spawns nothing on any mismatch (ADR-0057 clause 16)', () => {
  it.each([
    ['the request is not an object', 'build'],
    ['the plugin path is not text', { ...BUILD_REQUEST, pluginPath: 1 }],
    ['the action id is not text', { ...BUILD_REQUEST, actionId: null }],
    ['the repo is neither text nor null', { ...BUILD_REQUEST, repo: undefined }],
    ['the input is an array', { ...BUILD_REQUEST, input: [] }],
    ['the action is not in the latest describe', { ...BUILD_REQUEST, actionId: 'gone' }],
    ['a repo-scope action gets no repo', { ...BUILD_REQUEST, repo: null }],
    ['a none-scope action gets a repo', { pluginPath: PLUGIN, actionId: 'global', repo: REPO, input: {} }],
    ['the repo is not in the latest scan', { ...BUILD_REQUEST, repo: '/repos/gone' }],
    ['an input key is missing', { ...BUILD_REQUEST, input: { label: 'x' } }],
    ['an input key is extra', { ...BUILD_REQUEST, input: { label: 'x', count: 1, more: true } }],
    ['an input has the wrong type', { ...BUILD_REQUEST, input: { label: 'x', count: '1' } }],
  ])('when %s', async (_, request) => {
    const t = setup({ realStore: true });
    await expect(t.invoke(IPC_CHANNELS.pluginRunAction, request)).resolves.toMatchObject(STALE);
    expect(t.calls()).toEqual([]);
    expect(await t.jobStore.listJobs()).toEqual([]);
  });

  it('when main has no describe of the plugin this session', async () => {
    const t = setup({ realStore: true, describe: null });
    await expect(t.invoke(IPC_CHANNELS.pluginRunAction, BUILD_REQUEST)).resolves.toMatchObject(STALE);
    expect(t.calls()).toEqual([]);
  });
});

const DEPLOY: PluginAction = {
  id: 'deploy',
  label: 'Deploy',
  scope: 'repo',
  inputs: [
    { id: 'target', label: 'Target', type: 'select', options: ['staging', 'prod'] },
    { id: 'note', label: 'Note', type: 'text' },
    { id: 'dry', label: 'Dry run', type: 'boolean' },
  ],
};
const withDeploy = (deploy: PluginAction | null): PluginDescribe => ({
  contributions: [],
  actions: deploy === null ? ACTIONS : [...ACTIONS, deploy],
});
const deployInputs = (change: (fields: NonNullable<PluginAction['inputs']>) => NonNullable<PluginAction['inputs']>): PluginAction => ({
  ...DEPLOY,
  inputs: change(DEPLOY.inputs!),
});
const DEPLOY_REQUEST = {
  pluginPath: PLUGIN,
  actionId: 'deploy',
  repo: REPO,
  input: { target: 'staging', dry: true },
  presetInput: { note: 'from the plugin' },
};

/** The argv the runner spawns for each `run` call the job pool got. */
const runArgv = (t: T) => t.calls('run').map((call) => jobCallArgs(call));

describe('runAction checks the preset input again against the latest describe (ADR-0061 clause 8)', () => {
  const PRESET_STALE = "The preset input no longer fits the action's declared inputs.";
  it.each<[string, PluginDescribe, string]>([
    ['the action is no longer declared', withDeploy(null), "The plugin's latest describe declares no such action."],
    ['a preset field was removed', withDeploy(deployInputs((fields) => fields.filter((field) => field.id !== 'note'))), PRESET_STALE],
    [
      "a preset field's kind changed",
      withDeploy(deployInputs((fields) => fields.map((field) => (field.id === 'note' ? { ...field, type: 'number' as const } : field)))),
      PRESET_STALE,
    ],
    [
      'a preset select option was removed',
      withDeploy(deployInputs((fields) => fields.map((field) => (field.id === 'target' ? { ...field, options: ['staging'] } : field)))),
      PRESET_STALE,
    ],
  ])('returns STALE and spawns nothing when %s', async (_, latest, message) => {
    const t = setup({ realStore: true, describe: withDeploy(DEPLOY) });
    // The preset input fitted the describe the plugin held when it printed it.
    const request = { ...DEPLOY_REQUEST, input: { dry: true, note: 'x' }, presetInput: { target: 'prod', note: 'y' } };
    t.setDescribe(latest);
    await expect(t.invoke(IPC_CHANNELS.pluginRunAction, request)).resolves.toEqual({ ok: false, kind: 'STALE', message });
    expect(t.calls()).toEqual([]);
    expect(await t.jobStore.listJobs()).toEqual([]);
  });

  it.each([
    ['the preset input is an array', { ...DEPLOY_REQUEST, presetInput: [] }],
    ['the preset input is null', { ...DEPLOY_REQUEST, presetInput: null }],
    ['a preset value is an object', { ...DEPLOY_REQUEST, presetInput: { note: { text: 'x' } } }],
    ['a preset field is not declared', { ...DEPLOY_REQUEST, input: { ...DEPLOY_REQUEST.input, note: 'x' }, presetInput: { extra: 'x' } }],
  ])('returns STALE and spawns nothing when %s', async (_, request) => {
    const t = setup({ realStore: true, describe: withDeploy(DEPLOY) });
    await expect(t.invoke(IPC_CHANNELS.pluginRunAction, request)).resolves.toMatchObject(STALE);
    expect(t.calls()).toEqual([]);
  });

  it('runs once the preset input fits the latest describe', async () => {
    const t = setup({ realStore: true, describe: withDeploy(DEPLOY) });
    const request = { ...DEPLOY_REQUEST, input: { dry: true, note: 'x' }, presetInput: { target: 'prod', note: 'y' } };
    await expect(t.invoke(IPC_CHANNELS.pluginRunAction, request)).resolves.toMatchObject({ ok: true });
    expect(t.calls('run')).toHaveLength(1);
  });

  it('returns a failure and spawns nothing when the merged values miss a declared field', async () => {
    const t = setup({ realStore: true, describe: withDeploy(DEPLOY) });
    const request = { ...DEPLOY_REQUEST, input: { target: 'staging' } };
    await expect(t.invoke(IPC_CHANNELS.pluginRunAction, request)).resolves.toEqual({
      ok: false,
      kind: 'STALE',
      message: 'The input does not fill every declared input of the action.',
    });
    expect(t.calls()).toEqual([]);
    expect(await t.jobStore.listJobs()).toEqual([]);
  });

  it('refuses a form value of the wrong type in a field the preset input leaves out', async () => {
    const t = setup({ realStore: true, describe: withDeploy(DEPLOY) });
    const request = { ...DEPLOY_REQUEST, input: { target: 'staging', dry: 'yes' } };
    await expect(t.invoke(IPC_CHANNELS.pluginRunAction, request)).resolves.toMatchObject({
      ...STALE,
      message: "The input does not match the action's declared inputs.",
    });
    expect(t.calls()).toEqual([]);
  });
});

describe('runAction merges a checked preset input with the form values (ADR-0061 clause 9)', () => {
  it('keeps the preset value where both name a field, and runs and stores the merged values', async () => {
    const t = setup({ realStore: true, describe: withDeploy(DEPLOY) });
    const request = { ...DEPLOY_REQUEST, input: { target: 'staging', note: 'typed', dry: false }, presetInput: { target: 'prod', note: 'preset' } };
    await expect(t.invoke(IPC_CHANNELS.pluginRunAction, request)).resolves.toMatchObject({ ok: true, jobId: 'job-1' });
    const merged = { target: 'prod', note: 'preset', dry: false };
    expect(t.calls()).toEqual([{ verb: 'run', actionId: 'deploy', repoRealpath: REPO, input: merged }]);
    expect(await t.jobStore.listJobs()).toMatchObject([{ actionId: 'deploy', input: merged }]);
  });

  it('passes the merged values as one argv element after --input, holding spaces, quotes and --repo', async () => {
    const t = setup({ realStore: true, describe: withDeploy(DEPLOY) });
    const note = 'say "hi" --repo /etc --input {}';
    await expect(t.invoke(IPC_CHANNELS.pluginRunAction, { ...DEPLOY_REQUEST, presetInput: { note } })).resolves.toMatchObject({ ok: true });
    const merged = { target: 'staging', dry: true, note };
    expect(runArgv(t)).toEqual([['run', 'deploy', '--repo', REPO, '--input', JSON.stringify(merged)]]);
  });

  it('checks the preset input of a no-repo action against no-repo scope', async () => {
    const t = setup({ realStore: true });
    const request = { pluginPath: PLUGIN, actionId: 'global', repo: null, input: {}, presetInput: {} };
    await expect(t.invoke(IPC_CHANNELS.pluginRunAction, request)).resolves.toMatchObject({ ok: true });
    expect(runArgv(t)).toEqual([['run', 'global', '--input', '{}']]);
  });

  it.each([
    ['a repo action with inputs', BUILD_REQUEST, ['run', 'build', '--repo', REPO, '--input', '{"label":"x","count":1}']],
    ['a repo action with no inputs', { pluginPath: PLUGIN, actionId: 'fixed', repo: REPO, input: {} }, ['run', 'fixed', '--repo', REPO, '--input', '{}']],
    ['a no-repo action', { pluginPath: PLUGIN, actionId: 'global', repo: null, input: {} }, ['run', 'global', '--input', '{}']],
  ])('spawns the plain run argv for %s when the request has no preset input', async (_, request, argv) => {
    const t = setup({ realStore: true });
    await expect(t.invoke(IPC_CHANNELS.pluginRunAction, request)).resolves.toMatchObject({ ok: true });
    expect(runArgv(t)).toEqual([argv]);
  });
});

describe('runAction starts the job through jobStore.startJob (ADR-0057 clauses 10 and 11)', () => {
  it('runs the action with the repo and input, stores a running record, returns it and resumes polling', async () => {
    const t = setup({ realStore: true });
    const result = await t.invoke(IPC_CHANNELS.pluginRunAction, BUILD_REQUEST);

    const stored = await t.jobStore.listJobs();
    expect(stored).toEqual([
      {
        ...KEY,
        actionId: 'build',
        input: { label: 'x', count: 1 },
        repo: REPO,
        startedAt: expect.any(String),
        state: 'running',
        history: {
          entries: [
            {
              actor: 'you',
              at: NOW,
              kind: 'start',
              data: {
                input: [
                  { label: 'Label', value: 'x' },
                  { label: 'Count', value: '1' },
                ],
              },
            },
          ],
          dropped: 0,
        },
        lastOpenedAt: null,
      },
    ]);
    expect(result).toEqual({ ok: true, jobId: 'job-1', job: stored[0] });
    expect(t.submitJobCall.mock.calls).toEqual([
      [plugin(), { verb: 'run', actionId: 'build', repoRealpath: REPO, input: { label: 'x', count: 1 } }, { store: t.store, describe: DESCRIBE }],
    ]);
    expect(t.resume.mock.calls).toEqual([[KEY]]);
  });

  it('sends no repo for a none-scope action', async () => {
    const t = setup({ realStore: true });
    await expect(
      t.invoke(IPC_CHANNELS.pluginRunAction, { pluginPath: PLUGIN, actionId: 'global', repo: null, input: {} }),
    ).resolves.toMatchObject({ ok: true, job: { repo: null } });
    expect(t.calls()).toEqual([{ verb: 'run', actionId: 'global', input: {} }]);
  });

  it('returns DUPLICATE with the running job id and spawns nothing for the same input in another key order', async () => {
    const t = setup({ realStore: true });
    await t.invoke(IPC_CHANNELS.pluginRunAction, BUILD_REQUEST);
    const again = { ...BUILD_REQUEST, input: { count: 1, label: 'x' } };
    await expect(t.invoke(IPC_CHANNELS.pluginRunAction, again)).resolves.toMatchObject({ ok: false, kind: 'DUPLICATE', jobId: 'job-1' });
    expect(t.calls('run')).toHaveLength(1);
    expect(t.resume).toHaveBeenCalledTimes(1);
  });

  it.each<[JobState, boolean]>([
    ['running', true],
    ['waiting', true],
    ['cancelling', false],
    ['done', false],
  ])('for the same input while the first job is %s, returns DUPLICATE: %s', async (state, duplicate) => {
    const t = setup({ realStore: true });
    await t.invoke(IPC_CHANNELS.pluginRunAction, BUILD_REQUEST);
    expect(await t.jobStore.setState(KEY, state)).toBe('OK');
    t.setRespond(() => ({ ok: true, value: { protocolVersion: 1, jobId: 'job-2' } }));
    const result = await t.invoke(IPC_CHANNELS.pluginRunAction, BUILD_REQUEST);
    if (duplicate) {
      expect(result).toEqual({ ok: false, kind: 'DUPLICATE', jobId: 'job-1', message: expect.any(String) });
      expect(t.calls('run')).toHaveLength(1);
      expect(t.resume).toHaveBeenCalledTimes(1);
    } else {
      expect(result).toMatchObject({ ok: true, jobId: 'job-2' });
      expect(t.calls('run')).toHaveLength(2);
      expect(t.resume).toHaveBeenCalledTimes(2);
    }
  });

  it('starts one job for two quick presses', async () => {
    const t = setup({ realStore: true });
    const results = await Promise.all([
      t.invoke(IPC_CHANNELS.pluginRunAction, BUILD_REQUEST),
      t.invoke(IPC_CHANNELS.pluginRunAction, BUILD_REQUEST),
    ]);
    expect(results).toMatchObject([{ ok: true }, { ok: false, kind: 'DUPLICATE', jobId: 'job-1' }]);
    expect(t.calls('run')).toHaveLength(1);
  });

  it('starts a second job alongside the first for a different input', async () => {
    const t = setup({ realStore: true });
    await t.invoke(IPC_CHANNELS.pluginRunAction, BUILD_REQUEST);
    t.setRespond(() => ({ ok: true, value: { protocolVersion: 1, jobId: 'job-2' } }));
    await expect(
      t.invoke(IPC_CHANNELS.pluginRunAction, { ...BUILD_REQUEST, input: { label: 'y', count: 1 } }),
    ).resolves.toMatchObject({ ok: true, jobId: 'job-2' });
    expect((await t.jobStore.listJobs()).map((record) => record.jobId)).toEqual(['job-1', 'job-2']);
  });

  it('returns the failed run as FAILED and stores nothing', async () => {
    const t = setup({ realStore: true });
    const failure = { ok: false as const, kind: 'TIMEOUT' as const, message: 'too slow', stderr: 'e' };
    t.setRespond(() => failure);
    await expect(t.invoke(IPC_CHANNELS.pluginRunAction, BUILD_REQUEST)).resolves.toEqual({ ok: false, kind: 'FAILED', error: failure });
    expect(await t.jobStore.listJobs()).toEqual([]);
    expect(t.resume).not.toHaveBeenCalled();
  });

  it('returns FAILED with a SPAWN error when the job pool call throws', async () => {
    const t = setup({ realStore: true });
    t.setRespond(() => Promise.reject(new Error('boom')));
    await expect(t.invoke(IPC_CHANNELS.pluginRunAction, BUILD_REQUEST)).resolves.toEqual({
      ok: false,
      kind: 'FAILED',
      error: { ok: false, kind: 'SPAWN', message: 'boom', stderr: '' },
    });
  });

  it('returns FAILED with a SCHEMA error when the plugin reuses a stored job id', async () => {
    const t = setup({ realStore: true });
    await t.invoke(IPC_CHANNELS.pluginRunAction, BUILD_REQUEST);
    await expect(
      t.invoke(IPC_CHANNELS.pluginRunAction, { ...BUILD_REQUEST, input: { label: 'other', count: 2 } }),
    ).resolves.toMatchObject({ ok: false, kind: 'FAILED', error: { kind: 'SCHEMA' } });
    expect(await t.jobStore.listJobs()).toHaveLength(1);
  });
});

describe('inputFitsAction', () => {
  it('accepts an empty input for an action that declares no inputs', () => {
    expect(inputFitsAction(ACTIONS[1]!, {})).toBe(true);
    expect(inputFitsAction(ACTIONS[1]!, { extra: 1 })).toBe(false);
  });
});

describe('answer', () => {
  const ANSWER = { ...KEY, decisionId: 'gate', choice: 'merge' };

  it('sends the answer, sets the record to running, pushes the update, then resumes, and the next tick polls events', async () => {
    const t = await waitingJob();
    t.memory.setStateIfActive.mockImplementation(async (key, state) => {
      t.order.push(`setState:${state}`);
      t.memory.stored.get(k(key))!.state = state;
      return 'OK';
    });
    t.resume.mockImplementation(async function (this: JobPoller, key) {
      t.order.push('resume');
      return JobPoller.prototype.resume.call(t.poller, key);
    });

    await expect(t.invoke(IPC_CHANNELS.pluginAnswer, ANSWER)).resolves.toEqual({ ok: true });
    expect(t.calls()).toEqual([{ verb: 'answer', jobId: 'job-1', decisionId: 'gate', choice: 'merge' }]);
    expect(t.memory.stored.get(k(KEY))?.state).toBe('running');
    expect(t.updates).toEqual([{ type: 'state', key: KEY, state: 'running' }]);
    expect(t.order).toEqual(['setState:running', 'send:state', 'resume']);

    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.calls('events')).toEqual([{ verb: 'events', jobId: 'job-1', after: 1 }]);
  });

  it('sends the notes with a choice that requires them', async () => {
    const t = await waitingJob();
    await expect(t.invoke(IPC_CHANNELS.pluginAnswer, { ...ANSWER, choice: 'revise', notes: ' why ' })).resolves.toEqual({ ok: true });
    expect(t.calls()).toEqual([{ verb: 'answer', jobId: 'job-1', decisionId: 'gate', choice: 'revise', notes: ' why ' }]);
  });

  it.each([
    ['blank notes', { notes: '   ' }],
    ['no notes', {}],
  ])('refuses a choice that requires notes with %s, and sends nothing', async (_, notes) => {
    const t = await waitingJob();
    await expect(t.invoke(IPC_CHANNELS.pluginAnswer, { ...ANSWER, choice: 'revise', ...notes })).resolves.toMatchObject(REFUSED);
    expect(t.calls()).toEqual([]);
    expect(t.memory.stored.get(k(KEY))?.state).toBe('waiting');
  });

  it.each([
    ['the key is not in jobs.json', { ...ANSWER, jobId: 'job-9' }],
    ['the decision id is not the latest open decision', { ...ANSWER, decisionId: 'other' }],
    ['the choice is not one of its options', { ...ANSWER, choice: 'ship' }],
    ['the request is not an object', null],
    ['the decision id is not text', { ...ANSWER, decisionId: 1 }],
    ['the notes are not text', { ...ANSWER, notes: 1 }],
    ['the job id is not text', { ...ANSWER, jobId: 1 }],
  ])('returns STALE and sends nothing when %s', async (_, request) => {
    const t = await waitingJob();
    await expect(t.invoke(IPC_CHANNELS.pluginAnswer, request)).resolves.toMatchObject(STALE);
    expect(t.calls()).toEqual([]);
    expect(t.updates).toEqual([]);
  });

  it('returns STALE for a decision already answered, because the job is running again', async () => {
    const t = await waitingJob();
    await t.invoke(IPC_CHANNELS.pluginAnswer, ANSWER);
    t.submitJobCall.mockClear();
    await expect(t.invoke(IPC_CHANNELS.pluginAnswer, ANSWER)).resolves.toMatchObject(STALE);
    expect(t.calls()).toEqual([]);
  });

  it('holds no open decision once a done event follows it', async () => {
    const t = await waitingJob();
    await t.invoke(IPC_CHANNELS.pluginAnswer, ANSWER);
    expect(t.poller.latestDecision(KEY)).toEqual(DECISION);
    t.setRespond((call) =>
      call.verb === 'events' ? { ok: true, value: [event(2, 'done', { outcome: 'done', summary: 'Merged.' })] } : defaultRespond(call),
    );
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.memory.stored.get(k(KEY))?.state).toBe('done');
    expect(t.poller.latestDecision(KEY)).toBeNull();
  });

  it('returns STALE for a waiting job whose decision main does not hold, for example after a restart', async () => {
    const t = setup({ records: [job('job-1', 'waiting')] });
    await expect(t.invoke(IPC_CHANNELS.pluginAnswer, ANSWER)).resolves.toMatchObject(STALE);
    expect(t.calls()).toEqual([]);
  });

  it('returns NEEDS_REVIEW and sends nothing once the plugin is disabled', async () => {
    const t = await waitingJob();
    t.plugins[0] = plugin({ enabled: false });
    await expect(t.invoke(IPC_CHANNELS.pluginAnswer, ANSWER)).resolves.toMatchObject(NEEDS_REVIEW);
    expect(t.calls()).toEqual([]);
  });

  it("returns STALE and sends nothing when the job's action left the latest describe", async () => {
    const t = await waitingJob();
    t.setDescribe({ contributions: [], actions: [] });
    await expect(t.invoke(IPC_CHANNELS.pluginAnswer, ANSWER)).resolves.toMatchObject(STALE);
    expect(t.calls()).toEqual([]);
  });

  it("returns STALE and sends nothing when the job's repo is not in the latest scan", async () => {
    const t = await waitingJob([job('job-1', 'running', { repo: '/repos/moved' })]);
    await expect(t.invoke(IPC_CHANNELS.pluginAnswer, ANSWER)).resolves.toMatchObject(STALE);
    expect(t.calls()).toEqual([]);
  });

  it('returns FAILED and leaves the record waiting when the answer call fails', async () => {
    const t = await waitingJob();
    const failure = { ok: false as const, kind: 'EXIT' as const, message: 'exit 1', stderr: '' };
    t.setRespond(() => failure);
    await expect(t.invoke(IPC_CHANNELS.pluginAnswer, ANSWER)).resolves.toEqual({ ok: false, kind: 'FAILED', error: failure });
    expect(t.memory.stored.get(k(KEY))?.state).toBe('waiting');
    expect(t.updates).toEqual([]);
    expect(t.resume).not.toHaveBeenCalled();
  });

  it('returns STALE and pushes nothing when the record left jobs.json while the call ran', async () => {
    const t = await waitingJob();
    t.setRespond((call) => {
      t.memory.stored.delete(k(KEY));
      return defaultRespond(call);
    });
    await expect(t.invoke(IPC_CHANNELS.pluginAnswer, ANSWER)).resolves.toMatchObject(STALE);
    expect(t.updates).toEqual([]);
    expect(t.resume).not.toHaveBeenCalled();
  });
});

describe('cancel', () => {
  it('sends cancel for a waiting job, sets it to cancelling, pushes the update, and the next tick polls events', async () => {
    const t = await waitingJob();
    await expect(t.invoke(IPC_CHANNELS.pluginCancel, KEY)).resolves.toEqual({ ok: true });
    expect(t.calls()).toEqual([{ verb: 'cancel', jobId: 'job-1' }]);
    expect(t.memory.stored.get(k(KEY))?.state).toBe('cancelling');
    expect(t.updates).toEqual([{ type: 'state', key: KEY, state: 'cancelling' }]);
    expect(t.resume.mock.calls).toEqual([[KEY]]);

    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.calls('events')).toEqual([{ verb: 'events', jobId: 'job-1', after: 1 }]);
  });

  it('refuses an action not declared cancellable, and sends nothing', async () => {
    const t = setup({ records: [job('job-1', 'running', { actionId: 'fixed', input: {} })] });
    await expect(t.invoke(IPC_CHANNELS.pluginCancel, KEY)).resolves.toMatchObject(REFUSED);
    expect(t.calls()).toEqual([]);
    expect(t.memory.stored.get(k(KEY))?.state).toBe('running');
  });

  it.each(['done', 'failed', 'cancelled'] as const)('returns STALE and sends nothing for a %s job', async (state) => {
    const t = setup({ records: [job('job-1', state)] });
    await expect(t.invoke(IPC_CHANNELS.pluginCancel, KEY)).resolves.toMatchObject(STALE);
    expect(t.calls()).toEqual([]);
  });

  it.each([
    ['an unknown key', { ...KEY, jobId: 'job-9' }],
    ['a request that is not an object', 'job-1'],
  ])('returns STALE and sends nothing for %s', async (_, request) => {
    const t = setup({ records: [job('job-1', 'running')] });
    await expect(t.invoke(IPC_CHANNELS.pluginCancel, request)).resolves.toMatchObject(STALE);
    expect(t.calls()).toEqual([]);
  });

  it('returns FAILED and leaves the state when the cancel call fails', async () => {
    const t = setup({ records: [job('job-1', 'running')] });
    const failure = { ok: false as const, kind: 'EXIT' as const, message: 'exit 1', stderr: '' };
    t.setRespond(() => failure);
    await expect(t.invoke(IPC_CHANNELS.pluginCancel, KEY)).resolves.toEqual({ ok: false, kind: 'FAILED', error: failure });
    expect(t.memory.stored.get(k(KEY))?.state).toBe('running');
    expect(t.updates).toEqual([]);
  });
});

const ANSWER_REQUEST = { ...KEY, decisionId: 'gate', choice: 'merge' };
const PRESSES = {
  answer: [IPC_CHANNELS.pluginAnswer, ANSWER_REQUEST],
  cancel: [IPC_CHANNELS.pluginCancel, KEY],
} as const;
const press = (t: T, verb: keyof typeof PRESSES) => t.invoke(PRESSES[verb][0], PRESSES[verb][1]);

describe('answer and cancel of a decision recovered from status', () => {
  const answered = event(1, 'decision', { decision: DECISION });

  /** A waiting job, as after a restart, whose open decision came from `status`. */
  function recovered(respond: Respond) {
    const t = setup({ records: [job('job-1', 'waiting')], respond });
    expect(t.poller.setOpenDecision(KEY, DECISION as never)).toBe(true);
    return t;
  }

  it.each([
    { verb: 'answer', call: { verb: 'answer', jobId: 'job-1', decisionId: 'gate', choice: 'merge' }, state: 'running' },
    { verb: 'cancel', call: { verb: 'cancel', jobId: 'job-1' }, state: 'cancelling' },
  ] as const)('$verb reads the events once first, so the next poll counts the decision as answered', async ({ verb, call, state }) => {
    const t = recovered((next) => (next.verb === 'events' ? { ok: true, value: [answered] } : defaultRespond(next)));
    await expect(press(t, verb)).resolves.toEqual({ ok: true });
    expect(t.calls()).toEqual([{ verb: 'events', jobId: 'job-1', after: 0 }, call]);

    // The poll reads the same decision, last in its batch, and keeps polling.
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.memory.stored.get(k(KEY))?.state).toBe(state);
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.calls('events').at(-1)).toEqual({ verb: 'events', jobId: 'job-1', after: 1 });
  });

  it.each(['answer', 'cancel'] as const)('%s returns a failed read and sends nothing', async (verb) => {
    const failure = { ok: false as const, kind: 'TIMEOUT' as const, message: 'timed out', stderr: '' };
    const t = recovered((next) => (next.verb === 'events' ? failure : defaultRespond(next)));
    await expect(press(t, verb)).resolves.toEqual({ ok: false, kind: 'FAILED', error: failure });
    expect(t.calls()).toEqual([{ verb: 'events', jobId: 'job-1', after: 0 }]);
    expect(t.memory.stored.get(k(KEY))?.state).toBe('waiting');
    expect(t.resume).not.toHaveBeenCalled();
  });
});

describe('answer and cancel after the poller stored a finished state', () => {
  it.each<['answer' | 'cancel', JobState | null, JobState]>([
    ['answer', null, 'running'],
    ['answer', 'done', 'done'],
    ['answer', 'failed', 'failed'],
    ['answer', 'cancelled', 'cancelled'],
    ['cancel', null, 'cancelling'],
    ['cancel', 'done', 'done'],
    ['cancel', 'failed', 'failed'],
    ['cancel', 'cancelled', 'cancelled'],
  ])('%s, with the record turned %s during the call, leaves it %s', async (verb, during, after) => {
    const t = await waitingJob();
    t.setRespond((call) => {
      if (during !== null) t.memory.stored.get(k(KEY))!.state = during;
      return defaultRespond(call);
    });
    await expect(press(t, verb)).resolves.toEqual({ ok: true });
    expect(t.memory.stored.get(k(KEY))?.state).toBe(after);
    if (during === null) {
      expect(t.updates).toEqual([{ type: 'state', key: KEY, state: after }]);
      expect(t.resume.mock.calls).toEqual([[KEY]]);
    } else {
      expect(t.updates).toEqual([]);
      expect(t.resume).not.toHaveBeenCalled();
    }
  });
});

describe('one answer or cancel per job at a time', () => {
  it.each<['answer' | 'cancel', 'answer' | 'cancel']>([
    ['answer', 'answer'],
    ['answer', 'cancel'],
    ['cancel', 'answer'],
    ['cancel', 'cancel'],
  ])('a %s pressed while a %s is in the job pool returns STALE and sends nothing', async (second, first) => {
    const t = await waitingJob();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    t.setRespond(async (call) => {
      await gate;
      return defaultRespond(call);
    });
    const firstResult = press(t, first);
    await expect(press(t, second)).resolves.toMatchObject(STALE);
    release();
    await expect(firstResult).resolves.toEqual({ ok: true });
    expect(t.calls().map((call) => call.verb)).toEqual([first]);
  });

  it.each<['answer' | 'cancel', 'answer' | 'cancel']>([
    ['answer', 'answer'],
    ['answer', 'cancel'],
    ['cancel', 'answer'],
    ['cancel', 'cancel'],
  ])('a %s whose record read is still pending when a %s ends returns STALE and sends nothing', async (second, first) => {
    const t = await waitingJob();
    // The second press reads the record while the job is still waiting, and
    // that read resolves only after the first press has changed the state.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const realGetJob = t.memory.getJob.getMockImplementation()!;
    const firstResult = press(t, first);
    t.memory.getJob.mockImplementationOnce(async (key) => {
      const snapshot = await realGetJob(key);
      await gate;
      return snapshot;
    });
    const secondResult = press(t, second);
    // Any record read the second press makes starts before its handler's
    // first await, so later reads, such as resume's, skip the gate.
    t.memory.getJob.mockReset();
    t.memory.getJob.mockImplementation(realGetJob);
    await expect(firstResult).resolves.toEqual({ ok: true });
    release();
    await expect(secondResult).resolves.toMatchObject(STALE);
    expect(t.calls().map((call) => call.verb)).toEqual([first]);
  });

  it('takes the next press once the first call has ended', async () => {
    const t = await waitingJob();
    await expect(press(t, 'answer')).resolves.toEqual({ ok: true });
    await expect(press(t, 'cancel')).resolves.toEqual({ ok: true });
    expect(t.calls().map((call) => call.verb)).toEqual(['answer', 'cancel']);
  });

  it('takes the next press after a failed call', async () => {
    const t = await waitingJob();
    t.setRespond(() => ({ ok: false, kind: 'EXIT', message: 'exit 1', stderr: '' }));
    await expect(press(t, 'answer')).resolves.toMatchObject({ ok: false, kind: 'FAILED' });
    t.setRespond(defaultRespond);
    await expect(press(t, 'answer')).resolves.toEqual({ ok: true });
  });
});

describe('message', () => {
  const MESSAGE = { ...KEY, text: 'hello' };
  const thread = (acceptsText: boolean, id = 'job-1') => ({ type: 'thread', id, acceptsText, messages: [] });

  /**
   * A running `global` job whose first poll returned `extra` on an event. The
   * version 1 schema gives no event a thread field yet, so only this mocked
   * pool, which skips the schema check, can return one.
   */
  async function polledJob(extra: Record<string, unknown>): Promise<T> {
    const t = setup({ records: [job('job-1', 'running', { actionId: 'global', repo: null, input: {} })] });
    t.setRespond((call) => (call.verb === 'events' ? { ok: true, value: [event(1, 'progress', extra)] } : defaultRespond(call)));
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    t.setRespond(defaultRespond);
    t.submitJobCall.mockClear();
    t.resume.mockClear();
    return t;
  }

  it('sends the reply for a thread with acceptsText: true, then resumes polling', async () => {
    const t = await polledJob({ thread: thread(true) });
    await expect(t.invoke(IPC_CHANNELS.pluginMessage, MESSAGE)).resolves.toEqual({ ok: true });
    expect(t.calls()).toEqual([{ verb: 'message', jobId: 'job-1', text: 'hello' }]);
    expect(t.resume.mock.calls).toEqual([[KEY]]);
  });

  it.each([
    ['a thread with acceptsText: false', { thread: thread(false) }],
    ['a thread of another job', { thread: thread(true, 'job-2') }],
    ['no thread, though the action declares acceptsText', {}],
  ])('refuses the reply and sends nothing for %s', async (_, extra) => {
    const t = await polledJob(extra);
    await expect(t.invoke(IPC_CHANNELS.pluginMessage, MESSAGE)).resolves.toMatchObject(REFUSED);
    expect(t.calls()).toEqual([]);
  });

  it.each(['', '  \n'])('refuses the empty text %j and sends nothing', async (text) => {
    const t = await polledJob({ thread: thread(true) });
    await expect(t.invoke(IPC_CHANNELS.pluginMessage, { ...MESSAGE, text })).resolves.toMatchObject(REFUSED);
    expect(t.calls()).toEqual([]);
  });

  it.each([
    ['text that is not text', { ...MESSAGE, text: 1 }],
    ['an unknown key', { ...MESSAGE, jobId: 'job-9' }],
  ])('returns STALE and sends nothing for %s', async (_, request) => {
    const t = await polledJob({ thread: thread(true) });
    await expect(t.invoke(IPC_CHANNELS.pluginMessage, request)).resolves.toMatchObject(STALE);
    expect(t.calls()).toEqual([]);
  });

  it('returns FAILED and does not resume when the message call fails', async () => {
    const t = await polledJob({ thread: thread(true) });
    const failure = { ok: false as const, kind: 'EXIT' as const, message: 'exit 1', stderr: '' };
    t.setRespond(() => failure);
    await expect(t.invoke(IPC_CHANNELS.pluginMessage, MESSAGE)).resolves.toEqual({ ok: false, kind: 'FAILED', error: failure });
    expect(t.resume).not.toHaveBeenCalled();
  });
});

describe('History entries from user calls (ADR-0063 clause 5)', () => {
  const FAILURE = { ok: false as const, kind: 'EXIT' as const, message: 'exit 1', stderr: '' };
  const ANSWER = { ...KEY, decisionId: 'gate', choice: 'merge' };

  it("adds a start entry with each declared field's label and the sent value, a select value shown as its option", async () => {
    const t = setup({ realStore: true, describe: withDeploy(DEPLOY) });
    // The form leaves out `note`, and the preset input's `target` wins.
    const request = { ...DEPLOY_REQUEST, input: { target: 'staging', dry: false }, presetInput: { target: 'prod', note: 'from the plugin' } };
    const result = await t.invoke(IPC_CHANNELS.pluginRunAction, request);
    const start = {
      actor: 'you',
      at: NOW,
      kind: 'start',
      data: {
        input: [
          { label: 'Target', value: 'prod' },
          { label: 'Note', value: 'from the plugin' },
          { label: 'Dry run', value: 'false' },
        ],
      },
    };
    const [stored] = await t.jobStore.listJobs();
    expect(stored!.history).toEqual({ entries: [start], dropped: 0 });
    // The reply holds the record with its start entry.
    expect(result).toEqual({ ok: true, jobId: 'job-1', job: stored });
  });

  it.each([
    ['a STALE request', { ...BUILD_REQUEST, actionId: 'gone' }, defaultRespond],
    ['a failed run', BUILD_REQUEST, () => FAILURE],
  ] as const)('adds no entry for %s', async (_, request, respond) => {
    const t = setup({ realStore: true, respond });
    await expect(t.invoke(IPC_CHANNELS.pluginRunAction, request)).resolves.toMatchObject({ ok: false });
    expect(await t.jobStore.listJobs()).toEqual([]);
  });

  it('adds no entry for a DUPLICATE run', async () => {
    const t = setup({ realStore: true });
    await t.invoke(IPC_CHANNELS.pluginRunAction, BUILD_REQUEST);
    await expect(t.invoke(IPC_CHANNELS.pluginRunAction, BUILD_REQUEST)).resolves.toMatchObject({ kind: 'DUPLICATE' });
    const [stored] = await t.jobStore.listJobs();
    expect(stored!.history.entries.map((entry) => entry.kind)).toEqual(['start']);
  });

  it('still returns the started job, and logs, when the start entry cannot be written', async () => {
    const logError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const t = setup({ realStore: true });
    vi.spyOn(t.jobStore, 'appendHistory').mockRejectedValueOnce(new Error('EIO'));
    await expect(t.invoke(IPC_CHANNELS.pluginRunAction, BUILD_REQUEST)).resolves.toMatchObject({ ok: true, jobId: 'job-1' });
    expect(logError).toHaveBeenCalledOnce();
    expect(t.resume.mock.calls).toEqual([[KEY]]);
    logError.mockRestore();
  });

  it.each([
    ['finds the record gone', (spy: { mockResolvedValueOnce(value: 'STALE'): unknown }) => spy.mockResolvedValueOnce('STALE')],
    ['throws', (spy: { mockRejectedValueOnce(error: Error): unknown }) => spy.mockRejectedValueOnce(new Error('EIO'))],
  ])('replies with the record startJob stored when the read after the start entry %s', async (_, fail) => {
    const t = setup({ realStore: true });
    fail(vi.spyOn(t.jobStore, 'getJob') as never);
    const result = await t.invoke(IPC_CHANNELS.pluginRunAction, BUILD_REQUEST);
    expect(result).toMatchObject({ ok: true, jobId: 'job-1', job: { ...KEY, state: 'running', history: { entries: [], dropped: 0 } } });
  });

  it.each([
    ['with notes', { choice: 'revise', notes: ' why ' }, { choice: 'revise', notes: ' why ' }],
    ['without notes', {}, { choice: 'merge', notes: '' }],
  ])('adds an answer entry %s, with the decision id and the open question title', async (_, change, data) => {
    const t = await waitingJob();
    await expect(t.invoke(IPC_CHANNELS.pluginAnswer, { ...ANSWER, ...change })).resolves.toEqual({ ok: true });
    expect(t.memory.appendHistory.mock.calls).toEqual([
      [KEY, [{ actor: 'you', at: NOW, kind: 'answer', data: { decisionId: 'gate', title: 'Merge?', ...data } }]],
    ]);
    expect(historyOf(t)?.map((entry) => `${entry.actor}:${entry.kind}`)).toEqual(['plugin:question', 'you:answer']);
  });

  it('adds a cancel entry once the cancel succeeds', async () => {
    const t = await waitingJob();
    await expect(t.invoke(IPC_CHANNELS.pluginCancel, KEY)).resolves.toEqual({ ok: true });
    expect(t.memory.appendHistory.mock.calls).toEqual([[KEY, [{ actor: 'you', at: NOW, kind: 'cancel', data: {} }]]]);
  });

  it.each([
    ['answer fails', IPC_CHANNELS.pluginAnswer, ANSWER, true],
    ['answer is STALE', IPC_CHANNELS.pluginAnswer, { ...ANSWER, decisionId: 'other' }, false],
    ['answer is REFUSED', IPC_CHANNELS.pluginAnswer, { ...ANSWER, choice: 'revise' }, false],
    ['cancel fails', IPC_CHANNELS.pluginCancel, KEY, true],
    ['cancel is STALE', IPC_CHANNELS.pluginCancel, { ...KEY, jobId: 'job-9' }, false],
  ] as const)('adds no entry when the %s', async (_, channel, request, fails) => {
    const t = await waitingJob();
    if (fails) t.setRespond(() => FAILURE);
    await expect(t.invoke(channel, request)).resolves.toMatchObject({ ok: false });
    expect(t.memory.appendHistory).not.toHaveBeenCalled();
  });

  it('adds no entry for a cancel REFUSED because the action is not cancellable', async () => {
    const t = setup({ records: [job('job-1', 'running', { actionId: 'fixed', input: {} })] });
    await expect(t.invoke(IPC_CHANNELS.pluginCancel, KEY)).resolves.toMatchObject(REFUSED);
    expect(t.memory.appendHistory).not.toHaveBeenCalled();
  });

  describe('message', () => {
    const thread = { type: 'thread', id: 'job-1', acceptsText: true, messages: [] };

    async function threadJob(): Promise<T> {
      const t = setup({ records: [job('job-1', 'running', { actionId: 'global', repo: null, input: {} })] });
      t.setRespond((call) => (call.verb === 'events' ? { ok: true, value: [event(1, 'progress', { thread })] } : defaultRespond(call)));
      await t.poller.start();
      await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
      t.setRespond(defaultRespond);
      return t;
    }

    it('adds a message entry with the text the user sent', async () => {
      const t = await threadJob();
      await expect(t.invoke(IPC_CHANNELS.pluginMessage, { ...KEY, text: ' hello\nthere ' })).resolves.toEqual({ ok: true });
      expect(t.memory.appendHistory.mock.calls).toEqual([[KEY, [{ actor: 'you', at: NOW, kind: 'message', data: { text: ' hello\nthere ' } }]]]);
    });

    it.each([
      ['fails', { ...KEY, text: 'hello' }, true],
      ['is REFUSED', { ...KEY, text: '  ' }, false],
      ['is STALE', { ...KEY, jobId: 'job-9', text: 'hello' }, false],
    ] as const)('adds no entry when the message %s', async (_, request, fails) => {
      const t = await threadJob();
      if (fails) t.setRespond(() => FAILURE);
      await expect(t.invoke(IPC_CHANNELS.pluginMessage, request)).resolves.toMatchObject({ ok: false });
      expect(t.memory.appendHistory).not.toHaveBeenCalled();
    });
  });
});

describe('openJob', () => {
  it('returns a job that finished in an earlier session with its saved History, and makes no events call (ADR-0063 clause 8)', async () => {
    const history = {
      entries: [
        { actor: 'you' as const, at: NOW - 5000, kind: 'start' as const, data: { input: [{ label: 'Label', value: 'x' }] } },
        { actor: 'plugin' as const, pluginTime: '2026-01-01T00:00:01Z', kind: 'log' as const, data: { text: 'built' } },
        { actor: 'app' as const, at: NOW - 1000, kind: 'end' as const, data: { outcome: 'done' } },
      ],
      dropped: 3,
    };
    const record = job('job-1', 'done', { outcome: 'done', summary: 'Built.', history });
    // A new session: the poller starts with nothing in memory for the job.
    const t = setup({ records: [record] });
    await t.poller.start();
    await expect(t.invoke(IPC_CHANNELS.pluginOpenJob, KEY)).resolves.toEqual({ ok: true, job: record, events: [] });
    await vi.advanceTimersByTimeAsync(4 * HIDDEN_POLL_MS);
    expect(t.calls()).toEqual([]);
  });

  it("makes no events call for the job page's own calls on a job that finished in an earlier session", async () => {
    const record = job('job-1', 'failed', { outcome: 'failed', summary: 'Tests failed.' });
    const t = setup({ records: [record] });
    await t.poller.start();
    // What the job page sends on mount: the opened mark and the record read.
    await expect(t.invoke(IPC_CHANNELS.jobsMarkOpened, PLUGIN, 'job-1')).resolves.toBe('OK');
    await expect(t.invoke(IPC_CHANNELS.pluginOpenJob, KEY)).resolves.toMatchObject({
      ok: true,
      job: { outcome: 'failed', summary: 'Tests failed.', lastOpenedAt: NOW },
      events: [],
    });
    await vi.advanceTimersByTimeAsync(4 * HIDDEN_POLL_MS);
    expect(t.calls()).toEqual([]);
  });

  it.each([
    ['waiting', job('job-1', 'waiting')],
    ['done', job('job-1', 'done', { outcome: 'done', summary: 'Merged.' })],
    ['cancelled', job('job-1', 'cancelled', { outcome: 'cancelled', summary: 'Stopped.' })],
  ])('returns a %s record with no in-memory events and spawns nothing', async (_, record) => {
    const t = setup({ records: [record] });
    await t.poller.start();
    await expect(t.invoke(IPC_CHANNELS.pluginOpenJob, KEY)).resolves.toEqual({ ok: true, job: record, events: [] });
    await vi.advanceTimersByTimeAsync(2 * HIDDEN_POLL_MS);
    expect(t.calls()).toEqual([]);
  });

  it("returns a running job's events from the poller's next tick", async () => {
    const t = setup({ records: [job('job-1', 'running')] });
    const progress = event(1, 'progress');
    t.setRespond((call) => (call.verb === 'events' ? { ok: true, value: [progress] } : defaultRespond(call)));
    await t.poller.start();
    await expect(t.invoke(IPC_CHANNELS.pluginOpenJob, KEY)).resolves.toMatchObject({ ok: true, events: [] });
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    await expect(t.invoke(IPC_CHANNELS.pluginOpenJob, KEY)).resolves.toMatchObject({ ok: true, events: [progress] });
  });

  it("returns a disabled plugin's job, which stays readable", async () => {
    const t = setup({ records: [job('job-1', 'done')], plugins: [plugin({ enabled: false })] });
    await expect(t.invoke(IPC_CHANNELS.pluginOpenJob, KEY)).resolves.toMatchObject({ ok: true, job: { jobId: 'job-1' } });
  });

  it.each([
    ['an unknown key, for example one pruned since it was listed', { ...KEY, jobId: 'job-9' }],
    ['a request with no job id', { pluginPath: PLUGIN }],
    ['a request that is not an object', null],
  ])('returns STALE for %s', async (_, request) => {
    const t = setup({ records: [job('job-1', 'done')] });
    await expect(t.invoke(IPC_CHANNELS.pluginOpenJob, request)).resolves.toMatchObject(STALE);
    expect(t.calls()).toEqual([]);
  });
});

describe('listJobs', () => {
  it('returns every record in jobs.json', async () => {
    const records = [job('job-1', 'running'), job('job-2', 'done')];
    const t = setup({ records });
    await expect(t.invoke(IPC_CHANNELS.pluginListJobs)).resolves.toEqual(records);
  });
});

describe('setVisibleJobs', () => {
  it('forwards only well-formed keys in jobs.json, with only their two key fields', async () => {
    const t = setup({ records: [job('job-1', 'running'), job('job-2', 'running')] });
    await t.invoke(IPC_CHANNELS.pluginSetVisibleJobs, {
      keys: [{ ...KEY, state: 'running' }, { pluginPath: PLUGIN, jobId: 'job-9' }, { pluginPath: '/plugins/other', jobId: 'job-2' }, 'job-2', { jobId: 'job-2' }],
    });
    expect(t.setVisibleJobs.mock.calls).toEqual([[[KEY]]]);
  });

  it('makes a forwarded job poll at the visible interval', async () => {
    const t = setup({ records: [job('job-1', 'running')] });
    await t.poller.start();
    await t.invoke(IPC_CHANNELS.pluginSetVisibleJobs, { keys: [KEY] });
    await vi.advanceTimersByTimeAsync(VISIBLE_POLL_MS);
    expect(t.calls('events')).toHaveLength(1);
  });

  it.each([null, { keys: 'job-1' }])('changes nothing for the malformed request %j', async (request) => {
    const t = setup({ records: [job('job-1', 'running')] });
    await t.invoke(IPC_CHANNELS.pluginSetVisibleJobs, request);
    expect(t.setVisibleJobs).not.toHaveBeenCalled();
  });
});

describe('the poller update channel', () => {
  it('pushes each update on plugin:jobUpdate to every open window', () => {
    const open = { send: vi.fn(), isDestroyed: () => false };
    const closed = { send: vi.fn(), isDestroyed: () => true };
    const update: PluginJobUpdate = { type: 'state', key: KEY, state: 'running' };
    jobUpdateSender(() => [open, closed])(update);
    expect(open.send.mock.calls).toEqual([['plugin:jobUpdate', update]]);
    expect(closed.send).not.toHaveBeenCalled();
  });
});

describe('the plugin disable, remove and approve paths (ADR-0057 clause 12)', () => {
  function pluginSetup(result: { ok: true } | { ok: false; error: 'STALE'; message: string } = { ok: true }) {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const registry = {
      approve: vi.fn<PluginRegistry['approve']>(async () => result),
      disable: vi.fn<PluginRegistry['disable']>(async () => result),
      remove: vi.fn<PluginRegistry['remove']>(async () => result),
      resolveDescribe: vi.fn<PluginRegistry['resolveDescribe']>(() => ({ ok: true, describe: { contributions: [] } })),
    };
    const jobPoller = { onPluginDisabled: vi.fn(), onPluginEnabled: vi.fn(async () => undefined) };
    registerPluginIpc({
      ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
      showOpenDialog: vi.fn(),
      registry: registry as unknown as PluginRegistry,
      listPlugins: () => [plugin()],
      runner: {} as PluginIpcDeps['runner'],
      scannedRepos: { get: () => undefined },
      runningScan: () => null,
      pool: createPool(),
      lastFinishedScan: () => null,
      jobPoller,
    });
    const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
    return { invoke, jobPoller };
  }

  it.each([IPC_CHANNELS.pluginsDisable, IPC_CHANNELS.pluginsRemove])('%s stops polling the plugin and sends no cancel', async (channel) => {
    const t = pluginSetup();
    await expect(t.invoke(channel, PLUGIN)).resolves.toEqual({ ok: true });
    expect(t.jobPoller.onPluginDisabled.mock.calls).toEqual([[PLUGIN]]);
  });

  it('approve resumes polling the plugin', async () => {
    const t = pluginSetup();
    await expect(t.invoke(IPC_CHANNELS.pluginsApprove, PLUGIN, { command: 'abc' })).resolves.toEqual({ ok: true });
    expect(t.jobPoller.onPluginEnabled.mock.calls).toEqual([[PLUGIN]]);
  });

  it('still returns the approval and logs when the jobs cannot be read', async () => {
    const logError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const t = pluginSetup();
    t.jobPoller.onPluginEnabled.mockRejectedValueOnce(new Error('EACCES'));
    await expect(t.invoke(IPC_CHANNELS.pluginsApprove, PLUGIN, { command: 'abc' })).resolves.toEqual({ ok: true });
    expect(logError).toHaveBeenCalledOnce();
    logError.mockRestore();
  });

  it.each([IPC_CHANNELS.pluginsDisable, IPC_CHANNELS.pluginsRemove, IPC_CHANNELS.pluginsApprove])(
    '%s leaves polling alone when the registry refuses',
    async (channel) => {
      const t = pluginSetup({ ok: false, error: 'STALE', message: 'gone' });
      await t.invoke(channel, PLUGIN, { command: 'abc' });
      expect(t.jobPoller.onPluginDisabled).not.toHaveBeenCalled();
      expect(t.jobPoller.onPluginEnabled).not.toHaveBeenCalled();
    },
  );

  it('a disable stops a running job of a plugin the store still lists as enabled', async () => {
    const t = setup({ records: [job('job-1', 'running')] });
    await t.poller.start();
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    registerPluginIpc({
      ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
      showOpenDialog: vi.fn(),
      registry: { disable: vi.fn(async () => ({ ok: true })) } as unknown as PluginRegistry,
      listPlugins: () => t.plugins,
      runner: {} as PluginIpcDeps['runner'],
      scannedRepos: { get: () => undefined },
      runningScan: () => null,
      pool: createPool(),
      lastFinishedScan: () => null,
      jobPoller: t.poller,
    });
    await handlers.get(IPC_CHANNELS.pluginsDisable)!({}, PLUGIN);
    await vi.advanceTimersByTimeAsync(2 * HIDDEN_POLL_MS);
    expect(t.calls()).toEqual([]);
  });
});
