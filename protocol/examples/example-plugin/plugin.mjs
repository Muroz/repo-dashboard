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
//
// It also shows the four later version 1 additions (ADR-0061). The `page`
// view has 3 actions. One of them is a `run` target with preset input. The
// sample action's `pace` input is a `select` with a `default`. An answered
// job's `done` event carries next steps.
//
// The `task` nav page declares the input key `task` (ADR-0066), and the `nav`
// view lists tasks whose rows open it with that key (ADR-0068). `status` reads
// `--input` as JSON data only, and refuses a key that no page of the view
// declares. Its first primitive is a document: a walkthrough of a known task,
// a note for an unknown id, or, without a `task` key, a prompt to choose one.
// The walkthrough comes from fixed strings in this file.
//
// `jobState.mjs` keeps each job in files between calls.
//
// `describe` never touches the file system. `status` reads only the job state
// folder, for the `jobs` view's `openDecisions`, and never creates it. `--repo`
// is read as a string, and the folder need not exist. No verb reads the repo
// folder.

import { BadJobIdError, JobStateError, addAction, createJob, listJobs, loadJob, newJobId } from './jobState.mjs';

const PACES = ['steady', 'brisk'];

const SAMPLE_INPUTS = [
  { id: 'label', label: 'Label', type: 'text', description: 'A name for this run. The job shows it in its log and its final summary.' },
  {
    id: 'pace',
    label: 'Pace',
    type: 'select',
    options: PACES,
    default: PACES[0],
    description: 'A choice the job keeps for its Run again step. It never changes how fast the job runs.',
  },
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
    { kind: 'nav.page', id: 'task', title: 'Example task', view: 'task', inputs: ['task'] },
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

/**
 * The fixed tasks that the `nav` view lists and the `task` view shows. Each
 * title, summary and step is plain text: no line breaks and no Markdown
 * markers. A task may also have `diagram`, Mermaid source that its
 * walkthrough shows after the steps, and `files`, a Markdown paragraph that
 * follows the summary. The `t-1` paragraph mixes inline code with bare paths
 * and names that hold `_` and `__`, which the app must show as plain text.
 */
const TASKS = [
  {
    id: 't-1',
    title: 'Fix the login bug',
    summary: 'Users who change their password can still sign in with the old one.',
    files: 'Files: `src/main/__tests__/`, src/renderer/__tests__/ and snake_case_name.',
    steps: [
      'Reproduce the bug with a new test account',
      'Find where the session keeps the old password hash',
      'Clear the stored hash when the password changes',
      'Add a test that signs in after a password change',
    ],
  },
  {
    id: 't-2',
    title: 'Write the release notes',
    summary: 'Sum up what changed since the last release for the people who use the app.',
    steps: [
      'List the changes merged since the last release',
      'Group them into features, fixes and other changes',
      'Write one plain sentence for each change',
      'Ask a teammate to read the draft',
    ],
    diagram: [
      'sequenceDiagram',
      '  participant Author',
      '  participant Teammate',
      '  participant Main as Main (runs plugins)',
      '  Author->>Teammate: Send the draft',
      '  activate Teammate',
      '  Note right of Teammate: Reads each change',
      '  Teammate-->>Author: Comments',
      '  deactivate Teammate',
      '  Author-)Teammate: Final notes',
      '  Teammate-xAuthor: Approved',
      '  Author->>Main: Publish',
    ].join('\n'),
  },
  {
    id: 't-3',
    title: 'Tidy the build script',
    summary: 'The build script has grown steps that nothing uses any more.',
    steps: ['List each step the script runs', 'Remove the steps that no target needs', 'Run the build and check that its output is unchanged'],
    diagram: [
      'flowchart TD',
      '  list[List each build step] --> check{Does any target need it?}',
      '  check -->|yes| keep[Keep the step as it is]',
      '  check -->|no| remove[Remove the unused step]',
      '  keep --> build(Run the build and compare)',
      '  remove --> build',
    ].join('\n'),
  },
];

/**
 * The `task` view's walkthrough Markdown for `input`. A known task id gives
 * its heading, summary, its files paragraph when it has one, a list of steps
 * and, when the task has one, a mermaid fence with its diagram. An unknown id
 * gives a paragraph
 * and no list. No `task` key gives a prompt to pick one.
 */
function taskWalkthroughMarkdown(input) {
  if (input.task === undefined) {
    return '# Choose a task\n\nOpen a task from the Tasks list on the Example overview page.\n';
  }
  const known = TASKS.find((task) => task.id === input.task);
  if (known === undefined) {
    // The id came from another call's output, so it is only data here.
    // JSON.stringify quotes it and turns a line break into `\n`, so it stays
    // inside the paragraph and can't start a list or heading line.
    return `# Unknown task\n\nThe example plugin has no task with the id ${JSON.stringify(input.task)}.\n`;
  }
  const steps = known.steps.map((step) => `- ${step}`).join('\n');
  const diagram = known.diagram === undefined ? '' : `\n\`\`\`mermaid\n${known.diagram}\n\`\`\`\n`;
  const files = known.files === undefined ? '' : `${known.files}\n\n`;
  return `# Task ${known.id}\n\n${known.title}. ${known.summary}\n\n${files}${steps}\n${diagram}`;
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
      // The Done group asks the app to start it folded (ADR-0072).
      {
        type: 'list',
        title: 'Checks',
        groups: [
          { title: 'Open', items: [{ title: 'Review the release notes', tone: 'warning' }] },
          {
            title: 'Done',
            collapsed: true,
            items: [
              { title: 'Run the unit tests', tone: 'success' },
              { title: 'Build the app', tone: 'success' },
            ],
          },
        ],
      },
      { type: 'table', title: 'Runs', columns: ['Run', 'Tokens'], rows: [['first', 1200], ['second', 'n/a']] },
      { type: 'code', title: 'Log', language: 'text', text: 'ok 1 - example\n' },
    ],
    // A page may show up to 8 actions, where a card shows at most 2.
    actions: [
      { label: 'Run sample', target: { run: 'sample' } },
      // Presets only the label, so the run dialog still shows the Pace select
      // at its default beside the preset text.
      { label: 'Run a named check', target: { run: 'sample', input: { label: 'named check' } } },
      { label: 'Overview', target: { page: 'example-nav' } },
    ],
  }),
  nav: () => ({
    protocolVersion: 1,
    primitives: [
      { type: 'diff', title: 'Change', text: '--- a/example\n+++ b/example\n@@ -1 +1 @@\n-old\n+new\n' },
      { type: 'document', title: 'About', markdown: '# Example\n\nA plugin that returns **fixed** data.\n' },
      // Six short values, so the visual spec shows the stats row with several columns.
      {
        type: 'stats',
        title: 'Summary',
        items: [
          { label: 'Tasks', value: TASKS.length },
          { label: 'Open', value: 2 },
          { label: 'Done', value: 1 },
          { label: 'Runs', value: 14 },
          { label: 'Tokens', value: '18.4k' },
          { label: 'Last run', value: '2 days ago' },
        ],
      },
      // Each row opens the `task` page with its id as input (ADR-0068).
      {
        type: 'list',
        title: 'Tasks',
        groups: [{ items: TASKS.map(({ id, title }) => ({ title, detail: id, target: { page: 'task', input: { task: id } } })) }],
      },
    ],
  }),
  task: (_repo, input) => ({ protocolVersion: 1, primitives: [{ type: 'document', markdown: taskWalkthroughMarkdown(input) }] }),
  jobs: (repo) => {
    const open = repo === undefined ? [] : openDecisions(repo);
    return {
      protocolVersion: 1,
      primitives: [{ type: 'badge', label: 'Example jobs', tone: 'accent' }],
      actions: [
        { label: 'Run sample', target: { run: 'sample' } },
        { label: 'Open detail', target: { page: 'example-page' } },
      ],
      ...(open.length === 0 ? {} : { openDecisions: open }),
    };
  },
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
 * Appends one event to the log with the next `seq`. A message event gets its
 * id and time here, so they match the event's.
 */
function append(state, at, payload) {
  const seq = state.events.length + 1;
  const time = new Date(at).toISOString();
  const event = { seq, time, jobId: state.job.jobId, ...payload };
  if (payload.kind === 'message') event.message = { id: `m${seq}`, ...payload.message, time };
  state.events.push(event);
}

/**
 * How many times slower than `TIMELINE` the job runs: `EXAMPLE_PLUGIN_TIME_SCALE`
 * when it is a number from 1 to 100, and 1 otherwise. A test that must see the
 * job before its decision sets it. Every call of a job must see the same value,
 * because each call works out the job's events from its start time.
 */
function timeScale() {
  const scale = Number(process.env.EXAMPLE_PLUGIN_TIME_SCALE);
  return scale >= 1 && scale <= 100 ? scale : 1;
}

/** Adds the timeline steps, and the `done` that follows an answer, that are due by `until`. */
function tick(state, until) {
  const { job } = state;
  if (state.finished) return;
  const scale = timeScale();
  while (state.step < TIMELINE.length && job.startedAt + TIMELINE[state.step][0] * scale <= until) {
    const [offset, payload] = TIMELINE[state.step];
    append(state, job.startedAt + offset * scale, payload(job));
    state.step += 1;
  }
  if (state.answer !== null && state.answer.at + ANSWER_TO_DONE_MS <= until) {
    const { choice } = state.answer;
    const outcome = choice === 'discard' ? 'failed' : 'done';
    const summary = { merge: 'Merged', revise: 'Sent back for revision', discard: 'Discarded' }[choice];
    append(state, state.answer.at + ANSWER_TO_DONE_MS, { kind: 'done', outcome, summary: `${summary} "${job.label}".`, nextSteps: nextSteps(job) });
    state.finished = true;
  }
}

/**
 * What to offer once an answered job ends. A next step must fit the job's
 * scope, so a job without a repo offers the nav page and the `sample-global` action.
 */
function nextSteps(job) {
  if (job.repo === null) {
    return [
      { label: 'Overview', target: { page: 'example-nav' } },
      { label: 'Run again', target: { run: 'sample-global' } },
    ];
  }
  return [
    { label: 'Open detail', target: { page: 'example-page' } },
    // A job stored before `pace` existed has none, so it gets the default.
    { label: 'Run again', target: { run: 'sample', input: { label: job.label, pace: job.pace ?? PACES[0] } } },
  ];
}

/**
 * Applies one action at its time `at`. Returns the reason the job refuses it,
 * or undefined. A refused action changes nothing, so replaying it again later
 * refuses it again.
 */
function apply(state, action) {
  const { job } = state;
  if (action.kind === 'answer') {
    if (state.finished || state.step < TIMELINE.length || state.answer !== null) return `job ${job.jobId} is not waiting for an answer`;
    state.answer = { choice: action.choice, at: action.at };
    const items = [{ title: 'Choice', detail: action.choice }];
    if (action.notes !== '') items.push({ title: 'Notes', detail: action.notes });
    append(state, action.at, { kind: 'message', message: { from: 'plugin', body: [{ type: 'list', title: 'Your answer', groups: [{ items }] }] } });
    return undefined;
  }
  if (state.finished) return `job ${job.jobId} has finished`;
  if (action.kind === 'cancel') {
    append(state, action.at, { kind: 'done', outcome: 'cancelled', summary: `Cancelled "${job.label}".` });
    state.finished = true;
    return undefined;
  }
  append(state, action.at, { kind: 'message', message: { from: 'user', body: textBody(action.text) } });
  append(state, action.at, { kind: 'message', message: { from: 'plugin', body: [{ type: 'document', markdown: 'You wrote:' }, ...textBody(action.text)] } });
  return undefined;
}

/**
 * Works out the job's events by `now` from its job file and actions. Each
 * action comes after the timeline steps due by its `at`, so every call puts
 * the same events in the same order, and each event keeps its `seq` however
 * late or often `events` runs. Returns the events and, for each action, the
 * reason it was refused or undefined.
 */
function replay(job, actions, now) {
  const state = { job, events: [], step: 0, answer: null, finished: false };
  const refusals = actions.map((action) => {
    tick(state, action.at);
    return apply(state, action);
  });
  tick(state, now);
  return { events: state.events, refusals, waiting: !state.finished && state.step === TIMELINE.length && state.answer === null };
}

/**
 * The decision of each stored job on `repo` that waits for an answer now, as
 * the `openDecisions` of a `status` result. An app that restarted knows a
 * waiting job only from its own record, so this is how it learns the decision.
 */
function openDecisions(repo) {
  const now = Date.now();
  return listJobs()
    .filter(({ job, actions }) => job.repo === repo && replay(job, actions, now).waiting)
    .map(({ job }) => ({ jobId: job.jobId, decision: DECISION }));
}

/**
 * Adds `action` to job `id` and prints `output`, or exits 1 with the reason
 * the job refused it. A refused action stays on disk, and every later replay
 * refuses it again. `main` reports the errors `addAction` throws.
 */
function act(id, action, output) {
  const { job, actions } = addAction(id, action);
  const added = actions.at(-1);
  const refusal = replay(job, actions, added.at).refusals.at(-1);
  if (refusal !== undefined) refuse(refusal);
  else print(output);
}

/**
 * Parses `--input`. Returns `{ label, pace }`, or undefined after reporting
 * why not. An action without a `pace` input gets no `pace`.
 */
function readInput(action, inputText) {
  const declared = ACTION_INPUTS[action].map((field) => field.id);
  const defaults = { label: 'untitled', ...(declared.includes('pace') ? { pace: PACES[0] } : {}) };
  if (inputText === undefined) return defaults;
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
  const extra = Object.keys(input).find((key) => !declared.includes(key));
  if (extra !== undefined) {
    fail(`unknown input ${JSON.stringify(extra)}`);
    return undefined;
  }
  if (input.label !== undefined && typeof input.label !== 'string') {
    fail('input label must be a string');
    return undefined;
  }
  if (input.pace !== undefined && !PACES.includes(input.pace)) {
    fail(`input pace must be one of ${JSON.stringify(PACES)}`);
    return undefined;
  }
  return {
    ...defaults,
    ...(input.label === undefined || input.label === '' ? {} : { label: input.label }),
    ...(input.pace === undefined ? {} : { pace: input.pace }),
  };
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
  const input = readInput(action, options.input);
  if (input === undefined) return;
  const job = {
    jobId: newJobId(),
    action,
    repo: options.repo ?? null,
    ...input,
    startedAt: Date.now(),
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
  // Read the clock before the files: see `loadJob`.
  const now = Date.now();
  const { job, actions } = loadJob(options.job);
  for (const event of replay(job, actions, now).events) if (event.seq > after) print(event);
}

function cancelVerb(args) {
  const options = readRequired('cancel', args, ['--job'], ['--job']);
  if (options === undefined) return;
  // The `done` event carries the cancel's time, so the next verb on this job that replays it, `events` among them, reports it.
  act(options.job, { kind: 'cancel' }, { protocolVersion: 1, state: 'cancelling' });
}

function answerVerb(args) {
  const options = readRequired('answer', args, ['--job', '--decision', '--choice', '--notes'], ['--job', '--decision', '--choice']);
  if (options === undefined) return;
  const notes = options.notes ?? '';
  // An unknown or malformed job id is reported before anything wrong with the answer itself.
  loadJob(options.job);
  if (options.decision !== DECISION.id) refuse(`unknown decision ${JSON.stringify(options.decision)}`);
  else if (!DECISION.options.some((option) => option.id === options.choice)) refuse(`unknown choice ${JSON.stringify(options.choice)}`);
  else if (DECISION.requiresNotes.includes(options.choice) && notes.trim() === '') refuse(`choice ${options.choice} needs --notes`);
  else act(options.job, { kind: 'answer', choice: options.choice, notes }, { protocolVersion: 1 });
}

function messageVerb(args) {
  const options = readRequired('message', args, ['--thread', '--text'], ['--thread', '--text']);
  if (options === undefined) return;
  act(options.thread, { kind: 'message', text: options.text }, { protocolVersion: 1 });
}

const JOB_VERBS = { run: runVerb, events: eventsVerb, cancel: cancelVerb, answer: answerVerb, message: messageVerb };

/**
 * Parses the `status` verb's `--input` for `view`. Returns an object of
 * strings, or undefined after reporting why not. No `--input` is the same as
 * `{}`. A key must be in the `inputs` of a page backed by `view`.
 */
function readPageInput(view, inputText) {
  if (inputText === undefined) return {};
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
  const declared = DESCRIBE.contributions.filter((contribution) => contribution.view === view).flatMap((contribution) => contribution.inputs ?? []);
  const extra = Object.keys(input).find((key) => !declared.includes(key));
  if (extra !== undefined) {
    fail(`view ${view} takes no input ${JSON.stringify(extra)}`);
    return undefined;
  }
  const notText = Object.keys(input).find((key) => typeof input[key] !== 'string');
  if (notText !== undefined) {
    fail(`input ${JSON.stringify(notText)} must be a string`);
    return undefined;
  }
  return input;
}

function statusVerb(args) {
  const options = readOptions(args, ['--view', '--repo', '--input']);
  if (options === undefined) return;
  if (options.view === undefined) {
    fail('status needs --view');
    return;
  }
  if (!Object.hasOwn(VIEWS, options.view)) {
    fail(`unknown view ${JSON.stringify(options.view)}`);
    return;
  }
  const input = readPageInput(options.view, options.input);
  if (input === undefined) return;
  print(VIEWS[options.view](options.repo, input));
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
  fail('usage: plugin.mjs describe | status --view <id> [--repo <path>] [--input <json>] | run | events | cancel | answer | message');
}

main(process.argv.slice(2));
