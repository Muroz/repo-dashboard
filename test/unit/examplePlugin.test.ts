import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createProtocolValidator, loadProtocolSchemas } from '../../protocol/validate.mjs';

const protocolDir = fileURLToPath(new URL('../../protocol/', import.meta.url));
const pluginDir = join(protocolDir, 'examples', 'example-plugin');
const pluginPath = join(pluginDir, 'plugin.mjs');
const { supported, schemaSets } = loadProtocolSchemas(protocolDir);
const validateProtocol = createProtocolValidator(supported, schemaSets);

/** Asserts that `value` passes `schema` in the version 1 schema set. */
function expectValid(schema: string, value: unknown): void {
  expect(validateProtocol(schema, value, 1)).toEqual({ ok: true });
}

const PRIMITIVE_TYPES = readdirSync(join(protocolDir, 'schemas', 'primitives'))
  .map((file) => file.replace('.schema.json', ''))
  .sort();

const JOB_ID_PATTERN = new RegExp(
  (JSON.parse(readFileSync(join(protocolDir, 'schemas', 'v1', 'run.schema.json'), 'utf8')) as { properties: { jobId: { pattern: string } } })
    .properties.jobId.pattern,
);

interface Contribution {
  kind: string;
  id: string;
  view?: string;
  inputs?: string[];
  statusOnRefresh?: boolean;
  when?: { files: string[] };
}

interface Action {
  id: string;
  label: string;
  scope: string;
  inputs?: { id: string; type: string }[];
  confirm?: string;
  cancellable?: boolean;
  acceptsText?: boolean;
  sample?: boolean;
}

interface StatusOutput {
  primitives: {
    type: string;
    title?: string;
    markdown?: string;
    items?: { label: string; value: string | number }[];
    groups?:{ items: { title: string; detail?: string; target?: unknown }[] }[] }[];
  actions?: { label: string; target: { page?: string; run?: string } }[];
}

const manifest = JSON.parse(readFileSync(join(pluginDir, 'dashboard-plugin.json'), 'utf8')) as {
  command: string;
  contributions: Contribution[];
  actions: Action[];
} & Record<string, unknown>;

const views = manifest.contributions.flatMap((contribution) => (contribution.view ? [contribution.view] : []));

function contributionOf(kind: string, id?: string): Contribution {
  const found = manifest.contributions.find((contribution) => contribution.kind === kind && (id === undefined || contribution.id === id));
  if (!found) throw new Error(`The manifest has no ${kind} contribution${id === undefined ? '' : ` ${id}`}`);
  return found;
}

/** Runs the plugin file itself, so the shebang and the executable bit are part of what runs. */
function run(...args: string[]) {
  const result = spawnSync(pluginPath, args, { encoding: 'utf8' });
  if (result.error) throw result.error;
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** The schema the app checks `view`'s status against: the page schema for a view that backs only pages, else the card schema. */
function statusSchemaOf(view: string): string {
  const kinds = manifest.contributions.filter((contribution) => contribution.view === view).map((contribution) => contribution.kind);
  if (kinds.includes('repo.card')) return 'status.schema.json';
  return kinds.includes('repo.page') || kinds.includes('nav.page') ? 'page-status.schema.json' : 'status.schema.json';
}

function status(view: string, ...extra: string[]): StatusOutput {
  const result = run('status', '--view', view, ...extra);
  expect(result).toMatchObject({ code: 0, stderr: '' });
  const output = JSON.parse(result.stdout) as unknown;
  expectValid(statusSchemaOf(view), output);
  return output as StatusOutput;
}

/** The item titles of the page's lists, leaving out the fixed Checks list. */
function listTitles(output: StatusOutput): string[] {
  return output.primitives
    .filter((primitive) => primitive.type === 'list' && primitive.title !== 'Checks')
    .flatMap((list) => list.groups ?? [])
    .flatMap((group) => group.items.map((item) => item.title));
}

/** Asserts a usage error: exit code 2, nothing on stdout and exactly one line on stderr. */
function expectUsageError(args: string[], message: string): void {
  const result = run(...args);
  expect(result.code).toBe(2);
  expect(result.stdout).toBe('');
  expect(result.stderr).toMatch(/^[^\n]+\n$/);
  expect(result.stderr).toContain(message);
}

describe('example plugin manifest', () => {
  it('passes the version 1 manifest.schema.json and names plugin.mjs as its command', () => {
    expect(manifest.protocolVersion).toBe(1);
    expectValid('manifest.schema.json', manifest);
    expect(manifest.command).toBe('plugin.mjs');
  });

  it('declares every contribution kind, with two repo cards and two nav pages', () => {
    expect(manifest.contributions.map((contribution) => contribution.kind).sort()).toEqual([
      'nav.page',
      'nav.page',
      'repo.card',
      'repo.card',
      'repo.page',
      'settings.section',
    ]);
  });

  it('has one view with statusOnRefresh false, and gates each repo card on its own file', () => {
    const quiet = manifest.contributions.filter((contribution) => contribution.statusOnRefresh === false);
    expect(quiet).toHaveLength(1);
    expect(quiet[0]?.view).toBeDefined();
    const gated = manifest.contributions.filter((contribution) => contribution.when !== undefined);
    expect(gated.map((contribution) => [contribution.id, contribution.when])).toEqual([
      ['example-card', { files: ['.flows.yaml'] }],
      ['example-jobs-card', { files: ['example-jobs.marker'] }],
    ]);
  });

  it('declares the sample action with repo scope and the sample-global action without a repo', () => {
    expect(manifest.actions).toEqual([
      {
        id: 'sample',
        label: expect.any(String) as string,
        scope: 'repo',
        inputs: [
          expect.objectContaining({ id: 'label', type: 'text' }),
          expect.objectContaining({ id: 'pace', type: 'select', options: ['steady', 'brisk'], default: 'steady' }),
        ],
        confirm: expect.stringMatching(/\S/) as string,
        cancellable: true,
        acceptsText: true,
        sample: true,
      },
      expect.objectContaining({ id: 'sample-global', scope: 'none' }),
    ]);
    expect(manifest.actions.filter((action) => action.sample === true)).toHaveLength(1);
  });
});

describe('example plugin file', () => {
  it('starts with a node shebang and is executable', () => {
    expect(readFileSync(pluginPath, 'utf8').split('\n')[0]).toBe('#!/usr/bin/env node');
    expect(statSync(pluginPath).mode & 0o111).toBe(0o111);
  });
});

describe('example plugin describe', () => {
  it('prints output that passes the version 1 describe.schema.json and matches the manifest', () => {
    const result = run('describe');
    expect(result).toMatchObject({ code: 0, stderr: '' });
    const output = JSON.parse(result.stdout) as unknown;
    expectValid('describe.schema.json', output);
    const { command: _command, ...describeFields } = manifest;
    expect(output).toEqual(describeFields);
  });

  it('rejects an argument after describe', () => {
    expectUsageError(['describe', '--view', 'card'], 'usage:');
  });
});

describe('example plugin status', () => {
  it('declares at least one view', () => {
    expect(views.length).toBeGreaterThan(0);
  });

  for (const view of views) {
    it(`prints output for view ${view} that passes the version 1 ${statusSchemaOf(view)}`, () => {
      status(view);
    });
  }

  it('uses all seven version 0 primitive types across its views', () => {
    const used = new Set(views.flatMap((view) => status(view).primitives.map((primitive) => primitive.type)));
    expect(PRIMITIVE_TYPES).toHaveLength(7);
    expect([...used].sort()).toEqual(PRIMITIVE_TYPES);
  });

  it('returns a diff, a document, six short stats and a list on the nav view, in that order', () => {
    const nav = status(contributionOf('nav.page', 'example-nav').view ?? '');
    expect(nav.primitives.map((primitive) => primitive.type)).toEqual(['diff', 'document', 'stats', 'list']);
    const items = nav.primitives[2]?.items ?? [];
    expect(items).toHaveLength(6);
    for (const { value } of items) expect(String(value).length).toBeLessThanOrEqual(12);
  });

  it('keeps the two page actions of the first repo card', () => {
    expect(status(contributionOf('repo.card', 'example-card').view ?? '').actions).toEqual([
      { label: 'Open detail', target: { page: 'example-page' } },
      { label: 'Overview', target: { page: 'example-nav' } },
    ]);
  });

  it('gives the jobs card a run action for sample and a page action', () => {
    const targets = (status(contributionOf('repo.card', 'example-jobs-card').view ?? '').actions ?? []).map((action) => action.target);
    expect(targets).toEqual([{ run: 'sample' }, { page: contributionOf('repo.page').id }]);
  });

  it('targets only its own page contributions or repo-scope actions from any action', () => {
    const pageIds = manifest.contributions
      .filter((contribution) => contribution.kind === 'repo.page' || contribution.kind === 'nav.page')
      .map((contribution) => contribution.id);
    const repoActionIds = manifest.actions.filter((action) => action.scope === 'repo').map((action) => action.id);
    for (const view of views) {
      for (const { target } of status(view).actions ?? []) {
        if (target.run !== undefined) expect(repoActionIds).toContain(target.run);
        else expect(pageIds).toContain(target.page);
      }
    }
  });

  const missing = join(tmpdir(), `no-such-folder-${process.pid}-${Date.now()}`, 'example-name');
  const repoTitles: [repo: string, title: string][] = [
    ['/tmp/example-name', 'example-name'],
    [`${missing}/`, 'example-name'],
    ['example-name', 'example-name'],
    ['a//example-name//', 'example-name'],
    ['/', '/'],
    ['//', '//'],
    ['', 'No repo given'],
  ];
  for (const [repo, title] of repoTitles) {
    it(`titles the repo page list item ${JSON.stringify(title)} for --repo ${JSON.stringify(repo)}, without touching the path`, () => {
      expect(listTitles(status(contributionOf('repo.page').view ?? '', '--repo', repo))).toEqual([title]);
    });
  }

  it('shows a placeholder item on the repo page when --repo is absent', () => {
    expect(listTitles(status(contributionOf('repo.page').view ?? ''))).toEqual(['No repo given']);
  });

  it('exits 2 with one stderr line for an unknown view, even one holding a newline', () => {
    expectUsageError(['status', '--view', 'nope'], 'unknown view "nope"');
    expectUsageError(['status', '--view', 'a\nb'], 'unknown view "a\\nb"');
  });

  it('exits 2 with one stderr line for a view name inherited from Object.prototype', () => {
    expectUsageError(['status', '--view', 'toString'], 'unknown view "toString"');
  });

  it('exits 2 with one stderr line for missing or malformed options', () => {
    expectUsageError(['status'], 'status needs --view');
    expectUsageError(['status', '--repo', '/tmp/x'], 'status needs --view');
    expectUsageError(['status', '--view'], '--view needs a value');
    expectUsageError(['status', '--view', 'card', '--colour', 'red'], 'unknown option "--colour"');
    expectUsageError(['status', '--view', 'card', '--view', 'page'], '--view given twice');
  });

  it('exits 2 with one stderr line for an unknown or missing verb', () => {
    expectUsageError(['launch'], 'usage:');
    expectUsageError([], 'usage:');
  });
});

describe('example plugin task page', () => {
  const TASK = { kind: 'nav.page', id: 'task', title: 'Example task', view: 'task', inputs: ['task'] };
  const taskView = () => contributionOf('nav.page', 'task').view ?? '';
  const firstMarkdown = (output: StatusOutput) => {
    expect(output.primitives[0]?.type).toBe('document');
    return output.primitives[0]?.markdown ?? '';
  };

  it('declares the task nav page with inputs ["task"] in the manifest and in describe', () => {
    expect(contributionOf('nav.page', 'task')).toEqual(TASK);
    const described = JSON.parse(run('describe').stdout) as { contributions: Contribution[] };
    expect(described.contributions.find((contribution) => contribution.id === 'task')).toEqual(TASK);
  });

  const lines = (markdown: string) => markdown.split('\n');
  const listLines = (markdown: string) => lines(markdown).filter((line) => line.startsWith('- '));
  // A line that is not blank, a heading or a list item.
  const paragraphLines = (markdown: string) => lines(markdown).filter((line) => line.trim() !== '' && !/^(#|- )/.test(line));

  it.each(['t-1', 't-2', 't-3'])('prints a walkthrough document for task %s: its heading, a paragraph and a list of steps', (id) => {
    const markdown = firstMarkdown(status(taskView(), '--input', JSON.stringify({ task: id })));
    expect(lines(markdown)[0]).toBe(`# Task ${id}`);
    expect(paragraphLines(markdown).length).toBeGreaterThan(0);
    expect(listLines(markdown).length).toBeGreaterThan(1);
  });

  it('puts no code fence in the walkthrough for task t-1', () => {
    expect(firstMarkdown(status(taskView(), '--input', JSON.stringify({ task: 't-1' })))).not.toContain('```');
  });

  it('gives a t-2 participant a label of 19 or more characters', () => {
    const markdown = firstMarkdown(status(taskView(), '--input', '{"task":"t-2"}'));
    const labels = [...markdown.matchAll(/^ {2}participant \S+ as (.+)$/gm)].map((match) => match[1]!);
    expect(labels).toContain('Main (runs plugins)');
    expect(labels.some((label) => label.length >= 19)).toBe(true);
  });

  it('ends the t-3 walkthrough with a mermaid flowchart with two or more node labels of 20 or more characters', () => {
    const markdown = firstMarkdown(status(taskView(), '--input', '{"task":"t-3"}'));
    const fence = /\n```mermaid\nflowchart [^`]+\n```\n$/.exec(markdown);
    expect(fence).not.toBeNull();
    expect(markdown.indexOf('- Run the build and check that its output is unchanged')).toBeLessThan(fence!.index);
    // A node label sits in [..], {..} or (..) after the node id.
    const labels = [...fence![0].matchAll(/\b\w+[[{(]([^\]})]+)[\]})]/g)].map((match) => match[1]!);
    expect(labels.filter((label) => label.length >= 20).length).toBeGreaterThanOrEqual(2);
  });

  it('ends the t-2 walkthrough with a mermaid sequence diagram after its steps', () => {
    const markdown = firstMarkdown(status(taskView(), '--input', '{"task":"t-2"}'));
    const fence = /\n```mermaid\nsequenceDiagram\n[^`]+\n```\n$/.exec(markdown);
    expect(fence).not.toBeNull();
    expect(markdown.indexOf('- Ask a teammate to read the draft')).toBeLessThan(fence!.index);
    // Filled, open and cross arrow heads, a note and an activation bar, so
    // e2e/mermaidTheme.spec.ts draws each part the block colours in a sequence diagram.
    expect(fence![0]).toContain('->>');
    expect(fence![0]).toContain('-)');
    expect(fence![0]).toContain('-x');
    expect(fence![0]).toContain('Note right of');
    expect(fence![0]).toContain('activate');
  });

  it('walks through t-1 with its fixed summary, files paragraph and steps', () => {
    expect(firstMarkdown(status(taskView(), '--input', '{"task":"t-1"}'))).toBe(
      [
        '# Task t-1',
        '',
        'Fix the login bug. Users who change their password can still sign in with the old one.',
        '',
        'Files: `src/main/__tests__/`, src/renderer/__tests__/ and snake_case_name.',
        '',
        '- Reproduce the bug with a new test account',
        '- Find where the session keeps the old password hash',
        '- Clear the stored hash when the password changes',
        '- Add a test that signs in after a password change',
        '',
      ].join('\n'),
    );
  });

  it.each(['nope', 'T-1', ''])('prints an Unknown task document with no list of steps for the unknown id %j', (id) => {
    const markdown = firstMarkdown(status(taskView(), '--input', JSON.stringify({ task: id })));
    expect(markdown).toBe(`# Unknown task\n\nThe example plugin has no task with the id ${JSON.stringify(id)}.\n`);
    expect(listLines(markdown)).toEqual([]);
  });

  it('keeps an unknown id that holds line breaks and Markdown markers inside the one paragraph', () => {
    const markdown = firstMarkdown(status(taskView(), '--input', JSON.stringify({ task: 'a\n- step\r\n# b' })));
    expect(lines(markdown)).toEqual(['# Unknown task', '', 'The example plugin has no task with the id "a\\n- step\\r\\n# b".', '']);
  });

  it.each([[[]], [['--input', '{}']]])('prints a valid page status headed Choose a task for %j', (extra) => {
    const markdown = firstMarkdown(status(taskView(), ...extra));
    expect(lines(markdown)[0]).toBe('# Choose a task');
    expect(listLines(markdown)).toEqual([]);
  });

  it('puts nothing but the document on the task page', () => {
    for (const extra of [[], ['--input', '{"task":"t-1"}'], ['--input', '{"task":"nope"}']]) {
      expect(status(taskView(), ...extra).primitives.map((primitive) => primitive.type)).toEqual(['document']);
    }
  });

  it('lists tasks on the nav page whose rows open the task page with their id as input', () => {
    const nav = status(contributionOf('nav.page', 'example-nav').view ?? '');
    const items = nav.primitives.filter((primitive) => primitive.type === 'list').flatMap((list) => list.groups ?? []).flatMap((group) => group.items);
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) expect(item.target).toEqual({ page: 'task', input: { task: item.detail } });
    // Each row's id opens a task the task page knows.
    for (const item of items) {
      const markdown = firstMarkdown(status(taskView(), '--input', JSON.stringify({ task: item.detail })));
      expect(lines(markdown).slice(0, 3)).toEqual([`# Task ${item.detail ?? ''}`, '', expect.stringMatching(new RegExp(`^${item.title}\\. `))]);
    }
  });

  it('gives no list item a target on any repo.card view', () => {
    for (const card of manifest.contributions.filter((contribution) => contribution.kind === 'repo.card')) {
      const items = status(card.view ?? '').primitives.flatMap((primitive) => primitive.groups ?? []).flatMap((group) => group.items);
      expect(items.filter((item) => item.target !== undefined)).toEqual([]);
    }
  });

  it.each([
    [['--input', 'not json'], '--input is not JSON'],
    [['--input', '[]'], '--input must be a JSON object'],
    [['--input', 'null'], '--input must be a JSON object'],
    [['--input', '"t-1"'], '--input must be a JSON object'],
    [['--input', '{"colour":"red"}'], 'view task takes no input "colour"'],
    [['--input', '{"__proto__":"x"}'], 'view task takes no input "__proto__"'],
    [['--input', '{"task":1}'], 'input "task" must be a string'],
    [['--input', '{}', '--input', '{}'], '--input given twice'],
  ])('exits 2 with one stderr line for task status %j', (extra, message) => {
    expectUsageError(['status', '--view', 'task', ...extra], message);
  });

  it('exits 2 for an input key on a view whose pages declare no inputs', () => {
    expectUsageError(['status', '--view', 'nav', '--input', '{"task":"t-1"}'], 'view nav takes no input "task"');
  });
});

// The job verbs --------------------------------------------------------------

interface Decision {
  type: 'decision';
  id: string;
  options: { id: string; label: string }[];
  discards?: string[];
  requiresNotes?: string[];
}

interface ThreadMessage {
  id: string;
  from: 'plugin' | 'user';
  time: string;
  body: { type: string; groups?: { items: { title: string; detail?: string }[] }[] }[];
}

interface JobEvent {
  seq: number;
  time: string;
  jobId: string;
  kind: 'progress' | 'log' | 'decision' | 'message' | 'done';
  phase?: string;
  fraction?: number;
  line?: string;
  decision?: Decision;
  message?: ThreadMessage;
  outcome?: string;
  summary?: string;
  nextSteps?: { label: string; target: Record<string, unknown> }[];
}

describe('example plugin sample job', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'repo-dashboard-example-jobs-'));
    dirs.push(dir);
    return dir;
  }

  /** Runs the plugin with `EXAMPLE_PLUGIN_STATE_DIR` set to `stateDir`. */
  function runIn(stateDir: string, ...args: string[]) {
    const result = spawnSync(pluginPath, args, { encoding: 'utf8', env: { ...process.env, EXAMPLE_PLUGIN_STATE_DIR: stateDir } });
    if (result.error) throw result.error;
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  /** Runs a verb that prints one JSON object, checks it against `schema` and returns it. */
  function jsonVerb(stateDir: string, schema: string, ...args: string[]): Record<string, unknown> {
    const result = runIn(stateDir, ...args);
    expect(result).toMatchObject({ code: 0, stderr: '' });
    const output = JSON.parse(result.stdout) as Record<string, unknown>;
    expectValid(schema, output);
    return output;
  }

  function start(stateDir: string, action = 'sample', ...args: string[]): string {
    const extra = args.length > 0 || action !== 'sample' ? args : ['--repo', '/tmp/example-name', '--input', JSON.stringify({ label: 'demo' })];
    const output = jsonVerb(stateDir, 'run.schema.json', 'run', action, ...extra);
    return output.jobId as string;
  }

  /** Every event after `after`, each checked against the version 1 events.schema.json. */
  function events(stateDir: string, jobId: string, after = 0): JobEvent[] {
    const result = runIn(stateDir, 'events', '--job', jobId, '--after', String(after));
    expect(result).toMatchObject({ code: 0, stderr: '' });
    if (result.stdout === '') return [];
    expect(result.stdout.endsWith('\n')).toBe(true);
    return result.stdout
      .slice(0, -1)
      .split('\n')
      .map((line) => {
        const event = JSON.parse(line) as JobEvent;
        expectValid('events.schema.json', event);
        expect(event.jobId).toBe(jobId);
        return event;
      });
  }

  /**
   * Moves the job's clock back by `ms`, as if that much time had passed, so the
   * test needn't wait. It edits the job file and action files that jobState.mjs
   * writes, which the plugin itself never rewrites.
   */
  function age(stateDir: string, jobId: string, ms: number): void {
    const jobFile = join(stateDir, `${jobId}.json`);
    const job = JSON.parse(readFileSync(jobFile, 'utf8')) as { startedAt: number };
    job.startedAt -= ms;
    writeFileSync(jobFile, JSON.stringify(job));
    for (let seq = 1; existsSync(join(stateDir, `${jobId}.${seq}.json`)); seq += 1) {
      const actionFile = join(stateDir, `${jobId}.${seq}.json`);
      const action = JSON.parse(readFileSync(actionFile, 'utf8')) as { at: number };
      action.at -= ms;
      writeFileSync(actionFile, JSON.stringify(action));
    }
  }

  /**
   * Sets each action's time to the job start plus the matching offset, in
   * seq order. A test that orders an action against a timeline step or the
   * answer delay uses this, because the gap between two spawned calls grows
   * under load.
   */
  function placeActions(stateDir: string, jobId: string, offsets: number[]): void {
    const job = JSON.parse(readFileSync(join(stateDir, `${jobId}.json`), 'utf8')) as { startedAt: number };
    offsets.forEach((offset, index) => {
      const actionFile = join(stateDir, `${jobId}.${index + 1}.json`);
      const action = JSON.parse(readFileSync(actionFile, 'utf8')) as { at: number };
      action.at = job.startedAt + offset;
      writeFileSync(actionFile, JSON.stringify(action));
    });
  }

  /** Starts a sample job and follows it to its decision. Returns the job id and every event so far. */
  function toDecision(stateDir: string): { jobId: string; seen: JobEvent[] } {
    const jobId = start(stateDir);
    age(stateDir, jobId, 2000);
    const seen = events(stateDir, jobId);
    expect(seen.at(-1)?.kind).toBe('decision');
    return { jobId, seen };
  }

  const answer = (stateDir: string, jobId: string, ...args: string[]) =>
    jsonVerb(stateDir, 'answer.schema.json', 'answer', '--job', jobId, '--decision', 'merge-gate', ...args);

  /** The plain text of a message's list items, as `title` or `title: detail`. */
  const messageText = (message: ThreadMessage | undefined): string[] =>
    (message?.body ?? []).flatMap((primitive) =>
      (primitive.groups ?? []).flatMap((group) => group.items.map((item) => (item.detail === undefined ? item.title : `${item.title}: ${item.detail}`))),
    );

  it('run prints a job id in the run schema pattern, stores the job in the state folder and exits', () => {
    const stateDir = tempDir();
    const jobId = start(stateDir);
    expect(jobId).toMatch(JOB_ID_PATTERN);
    expect(readdirSync(stateDir)).toEqual([`${jobId}.json`]);
    expect(start(stateDir)).not.toBe(jobId);
  });

  it('keeps state under <home>/.repo-dashboard-example-plugin when EXAMPLE_PLUGIN_STATE_DIR is unset or empty', () => {
    const fakeHome = tempDir();
    for (const stateEnv of [undefined, '']) {
      const env: NodeJS.ProcessEnv = { ...process.env, HOME: fakeHome, EXAMPLE_PLUGIN_STATE_DIR: stateEnv };
      if (stateEnv === undefined) delete env.EXAMPLE_PLUGIN_STATE_DIR;
      const result = spawnSync(pluginPath, ['run', 'sample-global'], { encoding: 'utf8', env });
      expect(result.status).toBe(0);
      const { jobId } = JSON.parse(result.stdout) as { jobId: string };
      expect(existsSync(join(fakeHome, '.repo-dashboard-example-plugin', `${jobId}.json`))).toBe(true);
    }
    expect(statSync(join(fakeHome, '.repo-dashboard-example-plugin')).mode & 0o777).toBe(0o700);
  });

  // Each row is an EXAMPLE_PLUGIN_TIME_SCALE value and the scale the plugin
  // should use. The decision is due at 2000 ms times the scale.
  it.each([
    [undefined, 1],
    ['', 1],
    ['1', 1],
    ['3', 3],
    ['100', 100],
    ['0.5', 1],
    ['0', 1],
    ['-3', 1],
    ['101', 1],
    ['slow', 1],
    ['Infinity', 1],
  ])('EXAMPLE_PLUGIN_TIME_SCALE=%j stretches the sample job %ix', (scaleEnv, scale) => {
    const stateDir = tempDir();
    const env: NodeJS.ProcessEnv = { ...process.env, EXAMPLE_PLUGIN_STATE_DIR: stateDir, EXAMPLE_PLUGIN_TIME_SCALE: scaleEnv };
    if (scaleEnv === undefined) delete env.EXAMPLE_PLUGIN_TIME_SCALE;
    const run = (...args: string[]) => {
      const result = spawnSync(pluginPath, args, { encoding: 'utf8', env });
      expect(result).toMatchObject({ status: 0, stderr: '' });
      return result.stdout;
    };
    const { jobId } = JSON.parse(run('run', 'sample', '--repo', '/tmp/example-name', '--input', JSON.stringify({ label: 'demo' }))) as { jobId: string };
    const kinds = () => run('events', '--job', jobId, '--after', '0').trim().split('\n').map((line) => (JSON.parse(line) as JobEvent).kind);

    age(stateDir, jobId, 2000);
    expect(kinds().includes('decision')).toBe(scale === 1);
    age(stateDir, jobId, 2000 * (scale - 1));
    expect(kinds().at(-1)).toBe('decision');
  });

  /** Makes folder `dir` with exactly `mode`, which `mkdirSync` alone can't promise under a umask. */
  const folderWithMode = (mode: number) => (dir: string) => {
    mkdirSync(dir);
    chmodSync(dir, mode);
  };

  // Each row sets up the state folder path, then runs a job in it. `default`
  // rows leave EXAMPLE_PLUGIN_STATE_DIR unset, so the plugin uses <home>.
  const stateFolders: [name: string, where: 'default' | 'env', setUp: (dir: string) => void, refusal: string | null][] = [
    ['a missing folder', 'default', () => {}, null],
    ['a missing folder', 'env', () => {}, null],
    ['a folder with mode 0700', 'default', folderWithMode(0o700), null],
    ['a folder with mode 0700', 'env', folderWithMode(0o700), null],
    ['a folder others can read', 'default', folderWithMode(0o755), 'group or others have access'],
    ['a folder others can read', 'env', folderWithMode(0o755), 'group or others have access'],
    ['a folder only the group can write', 'default', folderWithMode(0o720), 'group or others have access'],
    ['a folder only others can enter', 'default', folderWithMode(0o701), 'group or others have access'],
    ['a symlink to a folder with mode 0700', 'default', (dir) => symlinkSync(tempDir(), dir), 'it is not a folder'],
    ['a regular file', 'default', (dir) => writeFileSync(dir, ''), 'it is not a folder'],
  ];
  it.each(stateFolders)('with %s as the %s state folder, refuses it only when unsafe', (_name, where, setUp, refusal) => {
    const fakeHome = tempDir();
    const dir = join(fakeHome, where === 'default' ? '.repo-dashboard-example-plugin' : 'state');
    setUp(dir);
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: fakeHome, EXAMPLE_PLUGIN_STATE_DIR: where === 'env' ? dir : undefined };
    if (where === 'default') delete env.EXAMPLE_PLUGIN_STATE_DIR;
    const result = spawnSync(pluginPath, ['run', 'sample-global'], { encoding: 'utf8', env });
    if (refusal === null) {
      expect(result.status).toBe(0);
      const { jobId } = JSON.parse(result.stdout) as { jobId: string };
      expect(readdirSync(dir)).toEqual([`${jobId}.json`]);
      expect(statSync(dir).mode & 0o777).toBe(0o700);
    } else {
      expect({ code: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({
        code: 1,
        stdout: '',
        stderr: `example plugin: refusing state folder ${JSON.stringify(dir)}: ${refusal}\n`,
      });
      if (statSync(dir).isDirectory()) expect(readdirSync(dir)).toEqual([]);
    }
  });

  it('never rewrites a file: events writes nothing, and each answer, cancel or message adds one action file', () => {
    const stateDir = tempDir();
    const { jobId } = toDecision(stateDir);
    const contents = () => Object.fromEntries(readdirSync(stateDir).map((name) => [name, readFileSync(join(stateDir, name), 'utf8')]));
    const atStart = contents();
    expect(Object.keys(atStart)).toEqual([`${jobId}.json`]);
    events(stateDir, jobId);
    expect(contents()).toEqual(atStart);

    runIn(stateDir, 'message', '--thread', jobId, '--text', 'hi');
    const afterMessage = contents();
    expect(afterMessage).toMatchObject(atStart);
    expect(JSON.parse(afterMessage[`${jobId}.1.json`] ?? '')).toMatchObject({ kind: 'message', text: 'hi' });

    // A refused answer still adds its file, and every later replay refuses it again.
    runIn(stateDir, 'answer', '--job', jobId, '--decision', 'merge-gate', '--choice', 'merge');
    runIn(stateDir, 'answer', '--job', jobId, '--decision', 'merge-gate', '--choice', 'discard');
    runIn(stateDir, 'cancel', '--job', jobId);
    const atEnd = contents();
    expect(atEnd).toMatchObject(afterMessage);
    expect(Object.keys(atEnd).sort()).toEqual([`${jobId}.1.json`, `${jobId}.2.json`, `${jobId}.3.json`, `${jobId}.4.json`, `${jobId}.json`]);
    // The cancel comes before the answer's done is due, so it ends the job.
    placeActions(stateDir, jobId, [2050, 2100, 2150, 2200]);
    age(stateDir, jobId, 1000);
    const all = events(stateDir, jobId);
    expect(all.filter((event) => event.kind === 'done')).toEqual([expect.objectContaining({ outcome: 'cancelled' })]);
    const answers = all.filter((event) => event.message?.from === 'plugin' && event.message.body[0]?.type === 'list');
    expect(answers.map((event) => messageText(event.message))).toEqual([['Choice: merge']]);
  });

  it('places a message sent during the run after the steps due at its time, the same on every call', () => {
    const stateDir = tempDir();
    const jobId = start(stateDir);
    jsonVerb(stateDir, 'message.schema.json', 'message', '--thread', jobId, '--text', 'early');
    // Between the log at 400 ms and the progress at 600 ms.
    placeActions(stateDir, jobId, [500]);
    age(stateDir, jobId, 2000);
    const all = events(stateDir, jobId);
    const kinds = all.map((event) => (event.kind === 'message' ? `message:${event.message?.from ?? ''}` : event.kind));
    expect(kinds.slice(0, 5)).toEqual(['progress', 'log', 'log', 'message:user', 'message:plugin']);
    expect(kinds.at(-1)).toBe('decision');
    expect(events(stateDir, jobId)).toEqual(all);
  });

  it('refuses an answer sent before the decision, and still takes one once the decision is out', () => {
    const stateDir = tempDir();
    const jobId = start(stateDir);
    expect(runIn(stateDir, 'answer', '--job', jobId, '--decision', 'merge-gate', '--choice', 'merge').code).toBe(1);
    age(stateDir, jobId, 2000);
    const seen = events(stateDir, jobId);
    expect(seen.at(-1)?.kind).toBe('decision');
    expect(seen.map((event) => event.kind)).not.toContain('done');
    answer(stateDir, jobId, '--choice', 'merge');
    age(stateDir, jobId, 1000);
    expect(events(stateDir, jobId, seen.length).map((event) => event.kind)).toEqual(['message', 'done']);
  });

  it('refuses to write through a symlink planted at the next action file', () => {
    const stateDir = tempDir();
    const jobId = start(stateDir);
    const target = join(tempDir(), 'target');
    writeFileSync(target, 'untouched');
    symlinkSync(target, join(stateDir, `${jobId}.1.json`));
    for (const args of [
      ['cancel', '--job', jobId],
      ['events', '--job', jobId, '--after', '0'],
    ]) {
      expect(runIn(stateDir, ...args)).toEqual({
        code: 1,
        stdout: '',
        stderr: `example plugin: job ${JSON.stringify(jobId)} has an unreadable action file\n`,
      });
    }
    expect(readFileSync(target, 'utf8')).toBe('untouched');
    expect(readdirSync(stateDir).sort()).toEqual([`${jobId}.1.json`, `${jobId}.json`]);
  });

  const validJob = (jobId: string) => JSON.stringify({ jobId, action: 'sample-global', repo: null, label: 'x', startedAt: Date.now() });
  // Each row plants something at the job file or at action file 1. The first row
  // plants a well-formed file of that kind. The plugin must refuse every other
  // row rather than read it as a missing file, which made a verb that adds an
  // action retry the same action file name for ever.
  const plantedFiles: [name: string, plant: (file: string, jobId: string) => void, valid: boolean][] = [
    ['a valid file', (file, jobId) => writeFileSync(file, file.endsWith(`${jobId}.json`) ? validJob(jobId) : JSON.stringify({ kind: 'message', text: 'hi', at: 0 })), true],
    ['an empty file', (file) => writeFileSync(file, ''), false],
    ['a file that is not JSON', (file) => writeFileSync(file, '{"kind":'), false],
    ['JSON null', (file) => writeFileSync(file, 'null'), false],
    ['a JSON number', (file) => writeFileSync(file, '5'), false],
    ['a JSON array', (file) => writeFileSync(file, '[]'), false],
    ['a folder', (file) => mkdirSync(file), false],
    ['a dangling symlink', (file) => symlinkSync(join(tmpdir(), 'repo-dashboard-no-such-file'), file), false],
  ];
  describe.each(['job file', 'action file'] as const)('with something planted at the %s', (what) => {
    it.each(plantedFiles)('reads %s, or refuses it with exit 1', (_name, plant, valid) => {
      const stateDir = tempDir();
      const jobId = 'job-planted';
      if (what === 'action file') writeFileSync(join(stateDir, `${jobId}.json`), validJob(jobId));
      plant(join(stateDir, what === 'job file' ? `${jobId}.json` : `${jobId}.1.json`), jobId);
      for (const args of [
        ['events', '--job', jobId, '--after', '0'],
        ['message', '--thread', jobId, '--text', 'next'],
      ]) {
        const result = runIn(stateDir, ...args);
        if (valid) expect(result, args[0]).toMatchObject({ code: 0, stderr: '' });
        else expect(result, args[0]).toEqual({ code: 1, stdout: '', stderr: `example plugin: job ${JSON.stringify(jobId)} has an unreadable ${what}\n` });
      }
    });
  });

  it('exits 1 for a job file that names another job', () => {
    const stateDir = tempDir();
    const jobId = 'job-planted';
    writeFileSync(join(stateDir, `${jobId}.json`), validJob('job-other'));
    expect(runIn(stateDir, 'events', '--job', jobId, '--after', '0')).toEqual({
      code: 1,
      stdout: '',
      stderr: `example plugin: job ${JSON.stringify(jobId)} has an unreadable job file\n`,
    });
  });

  /** Starts the plugin without waiting for it. `done` settles when it exits. */
  function spawnIn(stateDir: string, ...args: string[]) {
    const child = spawn(pluginPath, args, { env: { ...process.env, EXAMPLE_PLUGIN_STATE_DIR: stateDir } });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    const done = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, stdout, stderr }));
    });
    return { child, done };
  }

  it('makes a verb wait while a running process holds the temp file for the next action', async () => {
    const stateDir = tempDir();
    const { jobId, seen } = toDecision(stateDir);
    // This test's own process stands in for a verb that is still writing action 1.
    const temp = join(stateDir, `${jobId}.1.json.${process.pid}.tmp`);
    writeFileSync(temp, '');
    const answering = spawnIn(stateDir, 'answer', '--job', jobId, '--decision', 'merge-gate', '--choice', 'merge');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(answering.child.exitCode).toBeNull();
    writeFileSync(join(stateDir, `${jobId}.1.json`), JSON.stringify({ kind: 'message', text: 'first', at: Date.now() }));
    rmSync(temp);
    expect(await answering.done).toEqual({ code: 0, stdout: '{"protocolVersion":1}\n', stderr: '' });
    const added = events(stateDir, jobId, seen.length);
    expect(added.map((event) => event.message?.from)).toEqual(['user', 'plugin', 'plugin']);
    expect(messageText(added[0]?.message)).toEqual(['first']);
    expect(messageText(added[2]?.message)).toEqual(['Choice: merge']);
    expect(readdirSync(stateDir).sort()).toEqual([`${jobId}.1.json`, `${jobId}.2.json`, `${jobId}.json`]);
  });

  it('reports the job busy when a running process keeps the temp file for the next action', () => {
    const stateDir = tempDir();
    const jobId = start(stateDir);
    writeFileSync(join(stateDir, `${jobId}.1.json.${process.pid}.tmp`), '');
    expect(runIn(stateDir, 'events', '--job', jobId, '--after', '0')).toEqual({
      code: 1,
      stdout: '',
      stderr: `example plugin: job ${JSON.stringify(jobId)} is busy\n`,
    });
  });

  // Rows are temp file names. `{pid}` stands for a process that has ended and
  // `{self}` for this running test. A verb killed after it created its temp file
  // leaves the first row behind.
  it.each([
    ['the temp file of an ended process', '{jobId}.1.json.{pid}.tmp'],
    ['a temp file with no pid', '{jobId}.1.json..tmp'],
    ['a temp file with a pid that is not a number', '{jobId}.1.json.abc.tmp'],
    ["a running process's temp file for another job", 'job-other.1.json.{self}.tmp'],
  ])('does not wait for %s', (_name, pattern) => {
    const stateDir = tempDir();
    const { jobId, seen } = toDecision(stateDir);
    const ended = spawnSync(process.execPath, ['-e', '']);
    expect(ended.status).toBe(0);
    const name = pattern.replace('{jobId}', jobId).replace('{pid}', String(ended.pid)).replace('{self}', String(process.pid));
    writeFileSync(join(stateDir, name), '');
    // A wait would end in a `busy` refusal, which `jsonVerb` and `events` reject.
    jsonVerb(stateDir, 'cancel.schema.json', 'cancel', '--job', jobId);
    expect(events(stateDir, jobId, seen.length).at(-1)).toMatchObject({ kind: 'done', outcome: 'cancelled' });
    expect(readdirSync(stateDir).sort()).toEqual([`${jobId}.1.json`, name, `${jobId}.json`].sort());
  });

  it('loses no message when messages and events calls on one job run at once', async () => {
    const stateDir = tempDir();
    const { jobId, seen } = toDecision(stateDir);
    const texts = Array.from({ length: 6 }, (_unused, index) => `note ${index}`);
    const calls = [
      ...texts.map((text) => spawnIn(stateDir, 'message', '--thread', jobId, '--text', text)),
      ...texts.map(() => spawnIn(stateDir, 'events', '--job', jobId, '--after', '0')),
    ];
    for (const { done } of calls) expect((await done).code).toBe(0);
    const added = events(stateDir, jobId, seen.length);
    const fromUser = added.filter((event) => event.message?.from === 'user');
    expect(fromUser.flatMap((event) => messageText(event.message)).sort()).toEqual(texts);
    expect(added.map((event) => event.seq)).toEqual(added.map((_event, index) => seen.length + index + 1));
  });

  it('advances with time: early events hold no decision, and by 2 seconds it reaches the merge-gate decision', () => {
    const stateDir = tempDir();
    const jobId = start(stateDir);
    const early = events(stateDir, jobId);
    expect(early[0]).toMatchObject({ seq: 1, kind: 'progress', phase: 'prepare', fraction: 0 });
    expect(early.map((event) => event.kind)).not.toContain('decision');

    age(stateDir, jobId, 2000);
    const all = events(stateDir, jobId);
    // `age` moves the start time back, so only the event times differ.
    const withoutTime = (list: JobEvent[]) => list.map(({ time: _time, ...rest }) => rest);
    expect(withoutTime(all.slice(0, early.length))).toEqual(withoutTime(early));
    expect(all.map((event) => event.seq)).toEqual(all.map((_event, index) => index + 1));

    const progress = all.filter((event) => event.kind === 'progress');
    expect(new Set(progress.map((event) => event.phase))).toEqual(new Set(['prepare', 'build']));
    expect(progress.every((event) => typeof event.fraction === 'number')).toBe(true);
    expect(all.filter((event) => event.kind === 'log').length).toBeGreaterThanOrEqual(5);
    expect(all.find((event) => event.kind === 'log')?.line).toBe('Preparing "demo" for example-name');

    const kinds = all.map((event) => event.kind);
    expect(kinds.indexOf('message')).toBeGreaterThan(-1);
    expect(kinds.indexOf('message')).toBeLessThan(kinds.indexOf('decision'));
    expect(kinds.filter((kind) => kind === 'decision')).toHaveLength(1);
    const decision = all.at(-1)?.decision;
    expect(decision).toMatchObject({ id: 'merge-gate', requiresNotes: ['revise'], discards: ['discard'] });
    expect(decision?.options.map((option) => option.id)).toEqual(['merge', 'revise', 'discard']);

    // Waiting at the decision, it adds nothing more however long it waits.
    age(stateDir, jobId, 60_000);
    expect(events(stateDir, jobId, all.length)).toEqual([]);
  });

  it("lists the open decision of each job on the repo that waits, in the jobs view's openDecisions", () => {
    const stateDir = tempDir();
    const jobsView = (...extra: string[]) => jsonVerb(stateDir, 'status.schema.json', 'status', '--view', 'jobs', ...extra);
    const jobId = start(stateDir);
    // Still running, so nothing waits.
    expect(jobsView('--repo', '/tmp/example-name')).not.toHaveProperty('openDecisions');

    age(stateDir, jobId, 2000);
    const decision = events(stateDir, jobId).at(-1)?.decision;
    expect(jobsView('--repo', '/tmp/example-name').openDecisions).toEqual([{ jobId, decision }]);
    // Only jobs on the repo the call names.
    expect(jobsView('--repo', '/tmp/other')).not.toHaveProperty('openDecisions');
    expect(jobsView()).not.toHaveProperty('openDecisions');

    answer(stateDir, jobId, '--choice', 'merge');
    expect(jobsView('--repo', '/tmp/example-name')).not.toHaveProperty('openDecisions');
  });

  it.each([
    ['nothing else in the folder', () => {}, true],
    ['a state folder open to group and others', (dir: string) => chmodSync(dir, 0o755), false],
    ['a stray action file', (dir: string, jobId: string) => writeFileSync(join(dir, `${jobId}.99.json`), '{}\n'), true],
    ['a file whose name is not a job id', (dir: string, jobId: string) => writeFileSync(join(dir, '-bad.json'), readFileSync(join(dir, `${jobId}.json`))), true],
    ['a corrupt job file', (dir: string) => writeFileSync(join(dir, 'job-corrupt.json'), 'not json'), true],
    ['a job file whose id is not its name', (dir: string, jobId: string) => writeFileSync(join(dir, 'job-copy.json'), readFileSync(join(dir, `${jobId}.json`))), true],
  ] as const)('lists only the valid waiting job in openDecisions with %s', (_name, prepare, listed) => {
    const stateDir = tempDir();
    const jobId = start(stateDir);
    age(stateDir, jobId, 2000);
    const decision = events(stateDir, jobId).at(-1)?.decision;
    prepare(stateDir, jobId);

    const output = jsonVerb(stateDir, 'status.schema.json', 'status', '--view', 'jobs', '--repo', '/tmp/example-name');
    if (listed) expect(output.openDecisions).toEqual([{ jobId, decision }]);
    else expect(output).not.toHaveProperty('openDecisions');
  });

  it('reads no state and creates no folder for the jobs view when the state folder is missing', () => {
    const stateDir = join(tempDir(), 'missing');
    const output = jsonVerb(stateDir, 'status.schema.json', 'status', '--view', 'jobs', '--repo', '/tmp/example-name');
    expect(output).not.toHaveProperty('openDecisions');
    expect(existsSync(stateDir)).toBe(false);
  });

  it('prints only the events after --after, with the same seq on every call', () => {
    const stateDir = tempDir();
    const { jobId, seen } = toDecision(stateDir);
    expect(events(stateDir, jobId, 3)).toEqual(seen.slice(3));
    expect(events(stateDir, jobId, seen.length)).toEqual([]);
    expect(events(stateDir, jobId)).toEqual(seen);
  });

  it('runs sample-global with no repo', () => {
    const stateDir = tempDir();
    const jobId = start(stateDir, 'sample-global');
    age(stateDir, jobId, 2000);
    const all = events(stateDir, jobId);
    expect(all.find((event) => event.kind === 'log')?.line).toBe('Preparing "untitled"');
    expect(all.at(-1)?.kind).toBe('decision');
  });

  it('covers the decision, progress and thread primitives across a job', () => {
    const stateDir = tempDir();
    const { jobId, seen } = toDecision(stateDir);
    runIn(stateDir, 'message', '--thread', jobId, '--text', 'hello');
    const messages = [...seen, ...events(stateDir, jobId, seen.length)].flatMap((event) => (event.message ? [event.message] : []));
    // The messages form the job's thread, whose id is the job id and which takes typed replies.
    expectValid('thread.schema.json', { type: 'thread', id: jobId, acceptsText: true, messages });
    expectValid('decision.schema.json', seen.at(-1)?.decision);
    const bodyTypes = new Set(messages.flatMap((message) => message.body.map((primitive) => primitive.type)));
    expect(bodyTypes).toContain('progress');
    const progressInBody = messages.flatMap((message) => message.body).find((primitive) => primitive.type === 'progress');
    expectValid('progress.schema.json', progressInBody);
  });

  it('after answer merge, adds a message with the choice and notes, then done with outcome done', () => {
    const stateDir = tempDir();
    const { jobId, seen } = toDecision(stateDir);
    answer(stateDir, jobId, '--choice', 'merge', '--notes', 'ship it');
    age(stateDir, jobId, 1000);
    const after = events(stateDir, jobId, seen.length);
    expect(after.map((event) => event.kind)).toEqual(['message', 'done']);
    expect(messageText(after[0]?.message)).toEqual(['Choice: merge', 'Notes: ship it']);
    expect(after[1]).toMatchObject({ outcome: 'done', summary: 'Merged "demo".' });
    // A finished job adds nothing more.
    expect(events(stateDir, jobId, seen.length + 2)).toEqual([]);
  });

  it('offers the detail page and a Run again step that presets the label and pace once an answered repo job ends', () => {
    const stateDir = tempDir();
    const jobId = start(stateDir, 'sample', '--repo', '/tmp/example-name', '--input', JSON.stringify({ label: 'demo', pace: 'brisk' }));
    age(stateDir, jobId, 2000);
    answer(stateDir, jobId, '--choice', 'discard');
    age(stateDir, jobId, 1000);
    expect(events(stateDir, jobId).at(-1)).toMatchObject({
      kind: 'done',
      outcome: 'failed',
      nextSteps: [
        { label: 'Open detail', target: { page: 'example-page' } },
        { label: 'Run again', target: { run: 'sample', input: { label: 'demo', pace: 'brisk' } } },
      ],
    });
  });

  it('gives a job stored without a pace the default pace in its Run again step', () => {
    const stateDir = tempDir();
    const { jobId } = toDecision(stateDir);
    const jobFile = join(stateDir, `${jobId}.json`);
    const { pace, ...job } = JSON.parse(readFileSync(jobFile, 'utf8')) as Record<string, unknown>;
    expect(pace).toBe('steady');
    writeFileSync(jobFile, JSON.stringify({ ...job, pace: undefined }));
    answer(stateDir, jobId, '--choice', 'merge');
    age(stateDir, jobId, 1000);
    expect(events(stateDir, jobId).at(-1)?.nextSteps?.[1]?.target).toEqual({ run: 'sample', input: { label: 'demo', pace: 'steady' } });
  });

  it('offers only no-repo next steps once an answered job without a repo ends', () => {
    const stateDir = tempDir();
    const jobId = start(stateDir, 'sample-global');
    age(stateDir, jobId, 2000);
    answer(stateDir, jobId, '--choice', 'merge');
    age(stateDir, jobId, 1000);
    expect(events(stateDir, jobId).at(-1)?.nextSteps).toEqual([
      { label: 'Overview', target: { page: 'example-nav' } },
      { label: 'Run again', target: { run: 'sample-global' } },
    ]);
  });

  it('after answer revise with notes, ends done, and refuses revise without notes', () => {
    const stateDir = tempDir();
    const { jobId, seen } = toDecision(stateDir);
    for (const notes of [[], ['--notes', ''], ['--notes', '  ']]) {
      const refused = runIn(stateDir, 'answer', '--job', jobId, '--decision', 'merge-gate', '--choice', 'revise', ...notes);
      expect(refused).toMatchObject({ code: 1, stdout: '', stderr: 'example plugin: choice revise needs --notes\n' });
    }
    answer(stateDir, jobId, '--choice', 'revise', '--notes', 'one more pass');
    age(stateDir, jobId, 1000);
    const after = events(stateDir, jobId, seen.length);
    expect(messageText(after[0]?.message)).toEqual(['Choice: revise', 'Notes: one more pass']);
    expect(after.at(-1)).toMatchObject({ kind: 'done', outcome: 'done' });
  });

  it('after answer discard, ends with outcome failed', () => {
    const stateDir = tempDir();
    const { jobId, seen } = toDecision(stateDir);
    answer(stateDir, jobId, '--choice', 'discard');
    age(stateDir, jobId, 1000);
    const after = events(stateDir, jobId, seen.length);
    expect(messageText(after[0]?.message)).toEqual(['Choice: discard']);
    expect(after.at(-1)).toMatchObject({ kind: 'done', outcome: 'failed' });
  });

  it('waits the answer delay before done', () => {
    const stateDir = tempDir();
    const { jobId, seen } = toDecision(stateDir);
    answer(stateDir, jobId, '--choice', 'merge');
    // Put the answer in the future, so done can't be due yet.
    age(stateDir, jobId, -60_000);
    expect(events(stateDir, jobId, seen.length).map((event) => event.kind)).toEqual(['message']);
  });

  it('refuses an answer before the decision, to another decision, with an unknown choice or a second time', () => {
    const stateDir = tempDir();
    const early = start(stateDir);
    const refusal = (jobId: string, ...args: string[]) => runIn(stateDir, 'answer', '--job', jobId, ...args);
    expect(refusal(early, '--decision', 'merge-gate', '--choice', 'merge')).toMatchObject({
      code: 1,
      stderr: `example plugin: job ${early} is not waiting for an answer\n`,
    });

    const { jobId } = toDecision(stateDir);
    expect(refusal(jobId, '--decision', 'other', '--choice', 'merge')).toMatchObject({ code: 1, stderr: 'example plugin: unknown decision "other"\n' });
    expect(refusal(jobId, '--decision', 'merge-gate', '--choice', 'nope')).toMatchObject({ code: 1, stderr: 'example plugin: unknown choice "nope"\n' });
    answer(stateDir, jobId, '--choice', 'merge');
    expect(refusal(jobId, '--decision', 'merge-gate', '--choice', 'merge')).toMatchObject({ code: 1, stdout: '' });
  });

  it('after cancel, the next events end with done cancelled, and a second cancel is refused', () => {
    const stateDir = tempDir();
    const jobId = start(stateDir);
    expect(jsonVerb(stateDir, 'cancel.schema.json', 'cancel', '--job', jobId)).toEqual({ protocolVersion: 1, state: 'cancelling' });
    const all = events(stateDir, jobId);
    expect(all.at(-1)).toMatchObject({ kind: 'done', outcome: 'cancelled', summary: 'Cancelled "demo".' });
    expect(all.map((event) => event.kind)).not.toContain('decision');
    // The clock no longer moves a cancelled job.
    age(stateDir, jobId, 60_000);
    expect(events(stateDir, jobId, all.length)).toEqual([]);
    expect(runIn(stateDir, 'cancel', '--job', jobId)).toMatchObject({ code: 1, stdout: '', stderr: `example plugin: job ${jobId} has finished\n` });
  });

  it('cancels a job that waits at its decision, and then refuses an answer', () => {
    const stateDir = tempDir();
    const { jobId, seen } = toDecision(stateDir);
    jsonVerb(stateDir, 'cancel.schema.json', 'cancel', '--job', jobId);
    expect(runIn(stateDir, 'answer', '--job', jobId, '--decision', 'merge-gate', '--choice', 'merge').code).toBe(1);
    expect(events(stateDir, jobId, seen.length)).toEqual([expect.objectContaining({ kind: 'done', outcome: 'cancelled' })]);
  });

  it('message adds the user text and a plugin reply that echoes it, and is refused once the job has finished', () => {
    const stateDir = tempDir();
    const { jobId, seen } = toDecision(stateDir);
    const text = 'Looks good\nbut check part 2';
    expect(jsonVerb(stateDir, 'message.schema.json', 'message', '--thread', jobId, '--text', text)).toEqual({ protocolVersion: 1 });
    const after = events(stateDir, jobId, seen.length);
    expect(after.map((event) => [event.kind, event.message?.from])).toEqual([
      ['message', 'user'],
      ['message', 'plugin'],
    ]);
    expect(messageText(after[0]?.message)).toEqual([text]);
    expect(messageText(after[1]?.message)).toEqual([text]);
    expect(new Set(after.map((event) => event.message?.id)).size).toBe(2);

    jsonVerb(stateDir, 'cancel.schema.json', 'cancel', '--job', jobId);
    events(stateDir, jobId);
    expect(runIn(stateDir, 'message', '--thread', jobId, '--text', 'late')).toMatchObject({ code: 1, stderr: `example plugin: job ${jobId} has finished\n` });
  });

  it.each([
    ['events', '--job', 'no-such-job', '--after', '0'],
    ['cancel', '--job', 'no-such-job'],
    ['answer', '--job', 'no-such-job', '--decision', 'merge-gate', '--choice', 'merge'],
    ['message', '--thread', 'no-such-job', '--text', 'hi'],
  ])('%s exits 1 with one stderr line for an unknown job id', (...args) => {
    const stateDir = tempDir();
    expect(runIn(stateDir, ...args)).toEqual({ code: 1, stdout: '', stderr: 'example plugin: unknown job "no-such-job"\n' });
  });

  it('accepts exactly the job ids the run schema pattern accepts, and builds no path from any other', () => {
    const stateDir = tempDir();
    const ids = ['a', 'job.1_A-b', 'a'.repeat(64), 'a'.repeat(65), '../escape', 'a/b', '.hidden', '-x', '', 'a\nb', 'a b'];
    expect(ids.some((id) => JOB_ID_PATTERN.test(id))).toBe(true);
    expect(ids.some((id) => !JOB_ID_PATTERN.test(id))).toBe(true);
    for (const id of ids) {
      const result = runIn(stateDir, 'events', '--job', id, '--after', '0');
      if (JOB_ID_PATTERN.test(id)) expect(result, id).toMatchObject({ code: 1, stderr: `example plugin: unknown job ${JSON.stringify(id)}\n` });
      else expect(result, id).toMatchObject({ code: 2, stdout: '', stderr: `example plugin: bad job id ${JSON.stringify(id)}\n` });
    }
    expect(readdirSync(stateDir)).toEqual([]);
  });

  it.each([
    [['run'], 'run needs an action'],
    [['run', 'build'], 'unknown action "build"'],
    [['run', 'sample'], 'action sample needs --repo'],
    [['run', 'sample-global', '--repo', '/x'], 'action sample-global takes no --repo'],
    [['run', 'sample', '--repo', '/x', '--input', 'not json'], '--input is not JSON'],
    [['run', 'sample', '--repo', '/x', '--input', '[]'], '--input must be a JSON object'],
    [['run', 'sample', '--repo', '/x', '--input', '{"colour":"red"}'], 'unknown input "colour"'],
    [['run', 'sample-global', '--input', '{"label":"x"}'], 'unknown input "label"'],
    [['run', 'sample', '--repo', '/x', '--input', '{"label":3}'], 'input label must be a string'],
    [['run', 'sample', '--repo', '/x', '--input', '{"pace":"fast"}'], 'input pace must be one of ["steady","brisk"]'],
    [['run', 'sample', '--repo', '/x', '--input', '{"pace":1}'], 'input pace must be one of ["steady","brisk"]'],
    [['run', 'sample-global', '--input', '{"pace":"steady"}'], 'unknown input "pace"'],
    [['run', 'sample', '--repo', '/x', '--force', 'yes'], 'unknown option "--force"'],
    [['events', '--job', 'a'], 'events needs --after'],
    [['events', '--after', '0'], 'events needs --job'],
    [['events', '--job', 'a', '--after', '-1'], '--after must be a whole number, got "-1"'],
    [['events', '--job', 'a', '--after', '01'], '--after must be a whole number, got "01"'],
    [['cancel'], 'cancel needs --job'],
    [['answer', '--job', 'a', '--decision', 'merge-gate'], 'answer needs --choice'],
    [['message', '--thread', 'a'], 'message needs --text'],
  ])('exits 2 with one stderr line for %j, and stores nothing', (args, message) => {
    const stateDir = tempDir();
    const result = runIn(stateDir, ...args);
    expect(result).toEqual({ code: 2, stdout: '', stderr: `example plugin: ${message}\n` });
    expect(readdirSync(stateDir)).toEqual([]);
  });

  it('keeps a line break in the label out of the log line', () => {
    const stateDir = tempDir();
    const jobId = start(stateDir, 'sample', '--repo', '/r/x', '--input', JSON.stringify({ label: 'two\nlines' }));
    age(stateDir, jobId, 2000);
    expect(events(stateDir, jobId).find((event) => event.kind === 'log')?.line).toBe('Preparing "two lines" for x');
  });
});
