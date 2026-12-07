#!/usr/bin/env node
// The example plugin for protocol version 1. It answers `describe` and
// `status` with fixed data. Its `describe` output declares every contribution
// kind, and its views together use every version 0 primitive. See ../../SPEC.md.
//
// It also answers the job verbs `run`, `events`, `cancel`, `answer` and
// `message` for an offline sample job. The job starts no process and makes no
// network call: each `events` call works out from the clock which steps are
// due, so the job advances with time. Its progress, log lines and thread
// messages, and its one decision, cover the version 1 primitives.
// `jobState.mjs` keeps each job in a file between calls.
//
// `status` and `describe` never touch the file system: `--repo` is read as a
// string, and the folder need not exist. No verb reads the repo folder.

import { BadJobIdError, JobStateError, createJob, newJobId, withJob } from './jobState.mjs';

const SAMPLE_INPUTS = [
  { id: 'label', label: 'Label', type: 'text', description: 'A name for this run. The job shows it in its log and its final summary.' },
];

const DESCRIBE = {
  id: 'example',
  name: 'Example',
  version: '0.2.0',
  protocolVersion: 1,
  contributions: [
    { kind: 'repo.card', id: 'example-card', title: 'Example', view: 'card', when: { files: ['.flows.yaml'] } },
    { kind: 'repo.page', id: 'example-page', title: 'Example detail', view: 'page' },
    { kind: 'nav.page', id: 'example-nav', title: 'Example overview', view: 'nav', statusOnRefresh: false },
    { kind: 'settings.section', id: 'example-settings', title: 'Example' },
    { kind: 'repo.card', id: 'example-jobs-card', title: 'Example jobs', view: 'jobs', when: { files: ['example-jobs.marker'] } },
  ],
  settingsFields: [
    { id: 'label', label: 'Label', type: 'text', description: 'Any text. The example plugin never reads it.' },
    { id: 'enabled', label: 'Show extra rows', type: 'boolean' },
    { id: 'limit', label: 'Rows to show', type: 'number' },
    { id: 'sort', label: 'Sort by', type: 'select', options: ['name', 'updated'] },
  ],
  actions: [
    {
      id: 'sample',
      label: 'Run sample job',
      scope: 'repo',
      inputs: SAMPLE_INPUTS,
      confirm: 'Start the sample job? It runs offline for about 2 seconds, then asks how to finish.',
      cancellable: true,
      acceptsText: true,
      sample: true,
    },
    { id: 'sample-global', label: 'Run sample job without a repo', scope: 'none', cancellable: true, acceptsText: true },
  ],
  // The job verbs write state files in the folder `jobState.mjs` picks, never in a repo.
  capabilities: { writesFiles: true, usesNetwork: false, runsCommandsInRepos: false },
};

/** Inputs by action id. The `run` verb refuses any other input key. */
const ACTION_INPUTS = { sample: SAMPLE_INPUTS, 'sample-global': [] };

/**
 * The last part of a path, found by splitting the string. A trailing `/` is
 * ignored. A path made only of slashes, such as `/`, has no part and is
 * returned whole.
 */
function baseName(path) {
  return path.split('/').filter((part) => part !== '').pop() ?? path;
}

const VIEWS = {
  card: () => ({
    protocolVersion: 1,
    primitives: [
      { type: 'badge', label: 'Example', tone: 'success' },
      { type: 'stats', items: [{ label: 'Runs', value: 3 }, { label: 'State', value: 'idle' }] },
    ],
    actions: [
      { label: 'Open detail', target: { page: 'example-page' } },
      { label: 'Overview', target: { page: 'example-nav' } },
    ],
  }),
  page: (repo) => ({
    protocolVersion: 1,
    primitives: [
      {
        type: 'list',
        title: 'Repo',
        groups: [{ items: [repo === undefined || repo === '' ? { title: 'No repo given' } : { title: baseName(repo), detail: repo }] }],
      },
      { type: 'table', title: 'Runs', columns: ['Run', 'Tokens'], rows: [['first', 1200], ['second', 'n/a']] },
      { type: 'code', title: 'Log', language: 'text', text: 'ok 1 - example\n' },
    ],
  }),
  nav: () => ({
    protocolVersion: 1,
    primitives: [
      { type: 'diff', title: 'Change', text: '--- a/example\n+++ b/example\n@@ -1 +1 @@\n-old\n+new\n' },
      { type: 'document', title: 'About', markdown: '# Example\n\nA plugin that returns **fixed** data.\n' },
    ],
  }),
  jobs: () => ({
    protocolVersion: 1,
    primitives: [{ type: 'badge', label: 'Example jobs', tone: 'accent' }],
    actions: [
      { label: 'Run sample', target: { run: 'sample' } },
      { label: 'Open detail', target: { page: 'example-page' } },
    ],
  }),
};

/**
 * Writes one line to stderr and sets exit code 2, the code for bad usage.
 * Callers quote argv values with JSON.stringify, so a newline in one can't
 * split the line.
 */
function fail(message) {
  process.stderr.write(`example plugin: ${message}\n`);
  process.exitCode = 2;
}

/** Like `fail`, with exit code 1: the call was well formed but the job can't take it. */
function refuse(message) {
  process.stderr.write(`example plugin: ${message}\n`);
  process.exitCode = 1;
}

/**
 * Reads `--name value` pairs whose names are in `allowed`. Returns undefined,
 * after reporting why, on anything else, including a name given twice.
 */
function readOptions(args, allowed) {
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i];
    const value = args[i + 1];
    if (!allowed.includes(name)) {
      fail(`unknown option ${JSON.stringify(name)}`);
      return undefined;
    }
    if (value === undefined) {
      fail(`${name} needs a value`);
      return undefined;
    }
    if (Object.hasOwn(options, name.slice(2))) {
      fail(`${name} given twice`);
      return undefined;
    }
    options[name.slice(2)] = value;
  }
  return options;
}

/** Returns options holding every name in `required`, or undefined after reporting the first one missing. */
function readRequired(verb, args, allowed, required) {
  const options = readOptions(args, allowed);
  if (options === undefined) return undefined;
  const missing = required.find((name) => options[name.slice(2)] === undefined);
  if (missing !== undefined) {
    fail(`${verb} needs ${missing}`);
    return undefined;
  }
  return options;
}

function print(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

// The sample job --------------------------------------------------------------

/** How long after an answer the job reports `done`. */
const ANSWER_TO_DONE_MS = 300;

const DECISION = {
  type: 'decision',
  id: 'merge-gate',
  title: 'Finish the sample job',
  summary: 'The sample job built **3** parts. Merge keeps them, revise asks for another pass, and discard throws them away.',
  options: [
    { id: 'merge', label: 'Merge' },
    { id: 'revise', label: 'Revise' },
    { id: 'discard', label: 'Discard' },
  ],
  discards: ['discard'],
  requiresNotes: ['revise'],
  detail: { type: 'document', title: 'What each option does', markdown: '- **Merge** ends the job as done.\n- **Revise** needs notes and ends the job as done.\n- **Discard** ends the job as failed.\n' },
  jobName: 'Sample job',
};

/** A log line may hold no line break, so the user's label loses any. */
const oneLine = (text) => text.replace(/[\r\n]+/g, ' ');

const textBody = (text) => [{ type: 'list', groups: [{ items: [{ title: text }] }] }];

/**
 * The job's steps, as [milliseconds after start, payload of the event]. The
 * decision comes last, about 2 seconds after start.
 */
const TIMELINE = [
  [0, () => ({ kind: 'progress', phase: 'prepare', fraction: 0 })],
  [200, (job) => ({ kind: 'log', line: oneLine(`Preparing "${job.label}"${job.repo === null ? '' : ` for ${baseName(job.repo)}`}`) })],
  [400, () => ({ kind: 'log', line: 'Listing the sample parts' })],
  [600, () => ({ kind: 'progress', phase: 'prepare', fraction: 1 })],
  [700, () => ({ kind: 'progress', phase: 'build', fraction: 0 })],
  [900, () => ({ kind: 'log', line: 'Building part 1 of 3' })],
  [1100, () => ({ kind: 'progress', phase: 'build', fraction: 0.33 })],
  [1200, () => ({ kind: 'log', line: 'Building part 2 of 3' })],
  [1400, () => ({ kind: 'progress', phase: 'build', fraction: 0.67 })],
  [1500, () => ({ kind: 'log', line: 'Building part 3 of 3' })],
  [1700, () => ({ kind: 'progress', phase: 'build', fraction: 1 })],
  [1800, () => ({ kind: 'log', line: 'Build finished' })],
  [
    1900,
    () => ({
      kind: 'message',
      message: {
        from: 'plugin',
        body: [
          { type: 'document', markdown: 'The sample build is ready. Choose how to finish it.' },
          { type: 'progress', phase: 'build', fraction: 1 },
        ],
      },
    }),
  ],
  [2000, () => ({ kind: 'decision', decision: DECISION })],
];

/**
 * Appends one event to the job's log with the next `seq`. A message event
 * gets its id and time here, so they match the event's.
 */
function append(job, at, payload) {
  const seq = job.events.length + 1;
  const time = new Date(at).toISOString();
  const event = { seq, time, jobId: job.jobId, ...payload };
  if (payload.kind === 'message') event.message = { id: `m${seq}`, ...payload.message, time };
  job.events.push(event);
}

/**
 * Adds every event that is due by `now`. Events are added once and kept, so
 * each keeps its `seq` however late or often `events` runs. Every job verb
 * calls `advance` first, so events of the verb's own come after those already
 * due and the log stays in time order.
 */
function advance(job, now) {
  if (job.finished) return;
  while (job.step < TIMELINE.length && job.startedAt + TIMELINE[job.step][0] <= now) {
    const [offset, payload] = TIMELINE[job.step];
    append(job, job.startedAt + offset, payload(job));
    job.step += 1;
  }
  if (job.cancelRequested) {
    append(job, now, { kind: 'done', outcome: 'cancelled', summary: `Cancelled "${job.label}".` });
    job.finished = true;
  } else if (job.answer !== null && now >= job.answer.at + ANSWER_TO_DONE_MS) {
    const { choice } = job.answer;
    const outcome = choice === 'discard' ? 'failed' : 'done';
    const summary = { merge: 'Merged', revise: 'Sent back for revision', discard: 'Discarded' }[choice];
    append(job, job.answer.at + ANSWER_TO_DONE_MS, { kind: 'done', outcome, summary: `${summary} "${job.label}".` });
    job.finished = true;
  }
}

/** True when the decision is out and nothing has answered or ended the job. */
const isWaiting = (job) => job.step === TIMELINE.length && job.answer === null && !job.cancelRequested && !job.finished;

/**
 * Runs `change` on job `id` after adding the events due now, inside the job's
 * lock, saves the job and returns what `change` returned. `main` reports the
 * errors `withJob` throws.
 */
function updateJob(id, change) {
  return withJob(id, (job) => {
    advance(job, Date.now());
    return change(job);
  });
}

/** Parses `--input`. Returns the label, or undefined after reporting why not. */
function readLabel(action, inputText) {
  if (inputText === undefined) return 'untitled';
  let input;
  try {
    input = JSON.parse(inputText);
  } catch {
    fail('--input is not JSON');
    return undefined;
  }
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    fail('--input must be a JSON object');
    return undefined;
  }
  const declared = ACTION_INPUTS[action].map((field) => field.id);
  const extra = Object.keys(input).find((key) => !declared.includes(key));
  if (extra !== undefined) {
    fail(`unknown input ${JSON.stringify(extra)}`);
    return undefined;
  }
  if (input.label === undefined || input.label === '') return 'untitled';
  if (typeof input.label !== 'string') {
    fail('input label must be a string');
    return undefined;
  }
  return input.label;
}

function runVerb(args) {
  const [action, ...rest] = args;
  if (action === undefined) {
    fail('run needs an action');
    return;
  }
  if (!Object.hasOwn(ACTION_INPUTS, action)) {
    fail(`unknown action ${JSON.stringify(action)}`);
    return;
  }
  const options = readOptions(rest, ['--repo', '--input']);
  if (options === undefined) return;
  const scope = DESCRIBE.actions.find((declared) => declared.id === action).scope;
  if (scope === 'repo' && options.repo === undefined) {
    fail(`action ${action} needs --repo`);
    return;
  }
  if (scope === 'none' && options.repo !== undefined) {
    fail(`action ${action} takes no --repo`);
    return;
  }
  const label = readLabel(action, options.input);
  if (label === undefined) return;
  const job = {
    jobId: newJobId(),
    action,
    repo: options.repo ?? null,
    label,
    startedAt: Date.now(),
    step: 0,
    events: [],
    answer: null,
    cancelRequested: false,
    finished: false,
  };
  createJob(job);
  print({ protocolVersion: 1, jobId: job.jobId });
}

function eventsVerb(args) {
  const options = readRequired('events', args, ['--job', '--after'], ['--job', '--after']);
  if (options === undefined) return;
  if (!/^(0|[1-9][0-9]*)$/.test(options.after)) {
    fail(`--after must be a whole number, got ${JSON.stringify(options.after)}`);
    return;
  }
  const after = Number(options.after);
  const events = updateJob(options.job, (job) => job.events);
  for (const event of events) if (event.seq > after) print(event);
}

/**
 * The `updateJob` callback of `cancel`, `answer` and `message` returns the
 * reason it refuses the call, or undefined when it made its change. The verb
 * reports it here, after `withJob` has saved the job.
 */
function reportChange(refusal, output) {
  if (refusal !== undefined) refuse(refusal);
  else print(output);
}

function cancelVerb(args) {
  const options = readRequired('cancel', args, ['--job'], ['--job']);
  if (options === undefined) return;
  const refusal = updateJob(options.job, (job) => {
    if (job.finished) return `job ${job.jobId} has finished`;
    // The job stops at the next `events` call, which reports `done`.
    job.cancelRequested = true;
    return undefined;
  });
  reportChange(refusal, { protocolVersion: 1, state: 'cancelling' });
}

function answerVerb(args) {
  const options = readRequired('answer', args, ['--job', '--decision', '--choice', '--notes'], ['--job', '--decision', '--choice']);
  if (options === undefined) return;
  const notes = options.notes ?? '';
  const refusal = updateJob(options.job, (job) => {
    if (!isWaiting(job)) return `job ${job.jobId} is not waiting for an answer`;
    if (options.decision !== DECISION.id) return `unknown decision ${JSON.stringify(options.decision)}`;
    if (!DECISION.options.some((option) => option.id === options.choice)) return `unknown choice ${JSON.stringify(options.choice)}`;
    if (DECISION.requiresNotes.includes(options.choice) && notes.trim() === '') return `choice ${options.choice} needs --notes`;
    const now = Date.now();
    job.answer = { choice: options.choice, notes, at: now };
    const items = [{ title: 'Choice', detail: options.choice }];
    if (notes !== '') items.push({ title: 'Notes', detail: notes });
    append(job, now, { kind: 'message', message: { from: 'plugin', body: [{ type: 'list', title: 'Your answer', groups: [{ items }] }] } });
    return undefined;
  });
  reportChange(refusal, { protocolVersion: 1 });
}

function messageVerb(args) {
  const options = readRequired('message', args, ['--thread', '--text'], ['--thread', '--text']);
  if (options === undefined) return;
  const refusal = updateJob(options.thread, (job) => {
    if (job.finished) return `job ${job.jobId} has finished`;
    const now = Date.now();
    append(job, now, { kind: 'message', message: { from: 'user', body: textBody(options.text) } });
    append(job, now, {
      kind: 'message',
      message: { from: 'plugin', body: [{ type: 'document', markdown: 'You wrote:' }, ...textBody(options.text)] },
    });
    return undefined;
  });
  reportChange(refusal, { protocolVersion: 1 });
}

const JOB_VERBS = { run: runVerb, events: eventsVerb, cancel: cancelVerb, answer: answerVerb, message: messageVerb };

function statusVerb(args) {
  const options = readOptions(args, ['--view', '--repo']);
  if (options === undefined) return;
  if (options.view === undefined) {
    fail('status needs --view');
    return;
  }
  if (!Object.hasOwn(VIEWS, options.view)) {
    fail(`unknown view ${JSON.stringify(options.view)}`);
    return;
  }
  print(VIEWS[options.view](options.repo));
}

function main(argv) {
  const [verb, ...args] = argv;
  if (verb === 'describe' && args.length === 0) {
    print(DESCRIBE);
    return;
  }
  if (verb === 'status') {
    statusVerb(args);
    return;
  }
  if (verb !== undefined && Object.hasOwn(JOB_VERBS, verb)) {
    try {
      JOB_VERBS[verb](args);
    } catch (error) {
      // A malformed job id is bad usage. An unknown job, a busy job or an unsafe state folder is a refusal.
      if (error instanceof BadJobIdError) fail(error.message);
      else if (error instanceof JobStateError) refuse(error.message);
      else throw error;
    }
    return;
  }
  fail('usage: plugin.mjs describe | status --view <id> [--repo <path>] | run | events | cancel | answer | message');
}

main(process.argv.slice(2));
