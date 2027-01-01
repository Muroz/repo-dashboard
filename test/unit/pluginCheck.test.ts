import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SCRIPT_TEST_TIMEOUT_MS } from '../scriptTimeout';

// The timeout row waits out plugin-check's real 10-second limit.
vi.setConfig({ testTimeout: SCRIPT_TEST_TIMEOUT_MS });

const protocolDir = fileURLToPath(new URL('../../protocol/', import.meta.url));
const PLUGIN_CHECK = join(protocolDir, 'plugin-check');
const EXAMPLE = join(protocolDir, 'examples', 'example-plugin', 'plugin.mjs');

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));
const readFixture = (kind: 'valid' | 'invalid', file: string): unknown => readJson(join(protocolDir, 'fixtures', kind, file));

const STUB_VIEW = 'stub-view';
// A valid describe output that declares one view, for stubs that test status.
const DESCRIBE_ONE_VIEW = {
  ...(readFixture('valid', 'describe.minimal.json') as Record<string, unknown>),
  contributions: [{ kind: 'nav.page', id: 'stub', title: 'Stub', view: STUB_VIEW }],
};
const EMPTY_STATUS = { protocolVersion: 0, primitives: [] };

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'repo-dashboard-plugin-check-'));
  dirs.push(dir);
  return dir;
}

/** Writes an executable node script with `body` after its `#!` line, in a folder named `folder`. */
function writeStub(body: string, folder = 'plugin'): string {
  const dir = join(tempDir(), folder);
  mkdirSync(dir);
  const file = join(dir, 'stub.mjs');
  writeFileSync(file, `#!/usr/bin/env node\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}

/** A stub that prints `describeText` for describe and `statusText` for status. */
function printingStub(describeText: string, statusText: string): string {
  return writeStub(
    `process.stdout.write(process.argv[2] === 'describe' ? ${JSON.stringify(describeText)} : ${JSON.stringify(statusText)});`,
  );
}

/**
 * Runs plugin-check itself, so its `#!` line and executable bit are part of
 * what runs. `env` adds to this process's environment.
 */
function pluginCheck(args: string[], cwd?: string, env: Record<string, string> = {}) {
  const result = spawnSync(PLUGIN_CHECK, args, { encoding: 'utf8', cwd, env: { ...process.env, ...env } });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Runs plugin-check on the example plugin, with its job state in a new temp folder. */
function exampleCheck(args: string[] = []) {
  return pluginCheck([EXAMPLE, ...args], undefined, { EXAMPLE_PLUGIN_STATE_DIR: tempDir() });
}

describe('plugin-check file', () => {
  it('is an executable CommonJS script with a node #! line that loads the shared validator and its own schemas', () => {
    const text = readFileSync(PLUGIN_CHECK, 'utf8');
    expect(text.split('\n')[0]).toBe('#!/usr/bin/env node');
    expect(statSync(PLUGIN_CHECK).mode & 0o111).toBe(0o111);
    expect(text).toContain("await import('./validate.mjs')");
    expect(text).toContain('loadProtocolSchemas(__dirname)');
    expect(text).toContain('const TIMEOUT_MS = 10_000;');
    expect(text).toContain('shell: false');
  });
});

describe('plugin-check on the example plugin', () => {
  it('exits 0 after following its sample job through a decision to done, and reports a page with inputs and a list item target', () => {
    const result = exampleCheck();
    expect(result).toEqual({
      status: 0,
      stdout: [
        // 5 views, plus the task page's run with --input.
        'plugin-check: describe, 6 status run(s) and the sample job pass.',
        'plugin-check: the status runs cover a list item target and a page with inputs.',
        '',
      ].join('\n'),
      stderr: '',
    });
  });

  it('checks the task page without and with --input, and both outputs start with a walkthrough document', () => {
    // A wrapper that runs the example plugin and records each call's argv and stdout.
    const log = join(tempDir(), 'calls.log');
    const wrapper = writeStub(
      [
        "import { spawnSync } from 'node:child_process';",
        "import { appendFileSync } from 'node:fs';",
        'const argv = process.argv.slice(2);',
        `const result = spawnSync(${JSON.stringify(EXAMPLE)}, argv, { encoding: 'utf8' });`,
        `appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv, stdout: result.stdout }) + '\\n');`,
        'process.stdout.write(result.stdout);',
        'process.stderr.write(result.stderr);',
        'process.exitCode = result.status ?? 1;',
      ].join('\n'),
    );
    const result = pluginCheck([wrapper], undefined, { EXAMPLE_PLUGIN_STATE_DIR: tempDir() });
    expect(result).toMatchObject({ status: 0, stderr: '' });
    expect(result.stdout).toContain('a page with inputs');

    const calls = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { argv: string[]; stdout: string });
    const taskRuns = calls.filter(({ argv }) => argv[0] === 'status' && argv[2] === 'task');
    expect(taskRuns.map(({ argv }) => argv)).toEqual([
      ['status', '--view', 'task'],
      ['status', '--view', 'task', '--input', expect.stringMatching(/^\{"task":"[^"]*"\}$/) as string],
    ]);
    const headings = taskRuns.map(({ stdout }) => {
      const first = (JSON.parse(stdout) as { primitives: { type: string; markdown: string }[] }).primitives[0];
      expect(first?.type).toBe('document');
      return first?.markdown.split('\n')[0];
    });
    // plugin-check's sample value names no task in the fixed list.
    expect(headings).toEqual(['# Choose a task', '# Unknown task']);
  });

  it('puts the files paragraph for t-1 directly after its summary paragraph', () => {
    const result = spawnSync(EXAMPLE, ['status', '--view', 'task', '--input', '{"task":"t-1"}'], {
      encoding: 'utf8',
      env: { ...process.env, EXAMPLE_PLUGIN_STATE_DIR: tempDir() },
    });
    expect(result.status).toBe(0);
    const first = (JSON.parse(result.stdout) as { primitives: { type: string; markdown: string }[] }).primitives[0];
    expect(first?.type).toBe('document');
    const paragraphs = first!.markdown.split('\n\n');
    expect(paragraphs.slice(1, 3)).toEqual([
      'Fix the login bug. Users who change their password can still sign in with the old one.',
      'Files: `src/main/__tests__/`, src/renderer/__tests__/ and snake_case_name.',
    ]);
  });

  it('exits 0 with --repo set to a path that does not exist', () => {
    const missing = join(tmpdir(), `no-such-folder-${process.pid}-${Date.now()}`, 'repo');
    expect(exampleCheck(['--repo', missing])).toMatchObject({ status: 0, stderr: '' });
  });

  it('has a sample job that asks a decision and, once answered with its first option, ends done with 1 to 3 next steps', () => {
    const env = { ...process.env, EXAMPLE_PLUGIN_STATE_DIR: tempDir() };
    const runExample = (...args: string[]): string => {
      const result = spawnSync(EXAMPLE, args, { encoding: 'utf8', env });
      expect(result.status).toBe(0);
      return result.stdout;
    };
    type Event = { seq: number; kind: string; outcome?: string; decision?: { id: string; options: { id: string }[] }; nextSteps?: unknown[] };
    const eventsAfter = (jobId: string, after: number): Event[] =>
      runExample('events', '--job', jobId, '--after', String(after))
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as Event);
    const waitFor = (jobId: string, kind: string): Event[] => {
      const deadline = Date.now() + 10_000;
      for (;;) {
        const events = eventsAfter(jobId, 0);
        if (events.some((event) => event.kind === kind) || Date.now() > deadline) return events;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
      }
    };

    const { jobId } = JSON.parse(runExample('run', 'sample', '--repo', tempDir())) as { jobId: string };
    const decision = waitFor(jobId, 'decision').find((event) => event.kind === 'decision')?.decision;
    expect(decision).toBeDefined();
    runExample('answer', '--job', jobId, '--decision', decision!.id, '--choice', decision!.options[0]!.id);
    const done = waitFor(jobId, 'done').at(-1);
    expect(done).toMatchObject({ kind: 'done', outcome: 'done' });
    expect(done?.nextSteps?.length).toBeGreaterThanOrEqual(1);
    expect(done?.nextSteps?.length).toBeLessThanOrEqual(3);
  });

  describe('uses each addition of ADR-0061', () => {
    type Target = { page?: string; run?: string; input?: Record<string, unknown> };
    type Field = { id: string; type: string; options?: string[]; default?: string };
    type Description = {
      contributions: { kind: string; id: string; view?: string }[];
      actions: { id: string; scope: string; inputs?: Field[] }[];
    };
    const exampleOut = (...args: string[]): unknown => {
      const result = spawnSync(EXAMPLE, args, { encoding: 'utf8', env: { ...process.env, EXAMPLE_PLUGIN_STATE_DIR: tempDir() } });
      expect(result.status).toBe(0);
      return JSON.parse(result.stdout);
    };
    const description = (): Description => exampleOut('describe') as Description;

    it('declares an action input of type select whose default is one of its options', () => {
      const selects = description()
        .actions.flatMap((action) => action.inputs ?? [])
        .filter((field) => field.type === 'select' && field.default !== undefined);
      expect(selects.length).toBeGreaterThan(0);
      for (const field of selects) expect(field.options).toContain(field.default);
    });

    it('returns at least 3 actions from its repo.page view, one a run target with preset input', () => {
      const out = description();
      const page = out.contributions.find((contribution) => contribution.kind === 'repo.page');
      const { actions } = exampleOut('status', '--view', page!.view!, '--repo', '/tmp/example-name') as { actions?: { target: Target }[] };
      expect(actions?.length).toBeGreaterThanOrEqual(3);
      const preset = actions!.filter(({ target }) => target.run !== undefined && target.input !== undefined);
      expect(preset.length).toBeGreaterThan(0);
      // Each preset names a repo action and only its declared fields.
      for (const { target } of preset) {
        const action = out.actions.find((declared) => declared.id === target.run);
        expect(action?.scope).toBe('repo');
        const fields = (action?.inputs ?? []).map((field) => field.id);
        for (const key of Object.keys(target.input!)) expect(fields).toContain(key);
      }
    });
  });

  it('returns exactly one collapsed list group from its repo.page view, labelled Done with at least 2 items', () => {
    const runExample = (...args: string[]): unknown => {
      const result = spawnSync(EXAMPLE, args, { encoding: 'utf8' });
      expect(result.status).toBe(0);
      return JSON.parse(result.stdout);
    };
    type Group = { title?: string; collapsed?: unknown; items: unknown[] };
    const description = runExample('describe') as { contributions: { kind: string; view?: string }[] };
    const page = description.contributions.find((contribution) => contribution.kind === 'repo.page');
    const { primitives } = runExample('status', '--view', page!.view!, '--repo', '/tmp/example-name') as {
      primitives: { type: string; groups?: Group[] }[];
    };
    const collapsed = primitives
      .filter((primitive) => primitive.type === 'list')
      .flatMap((list) => list.groups ?? [])
      .filter((group) => group.collapsed === true);
    expect(collapsed).toHaveLength(1);
    expect(collapsed[0]?.title).toBe('Done');
    expect(collapsed[0]?.items.length).toBeGreaterThanOrEqual(2);
  });

  it('uses every primitive schema and every contribution kind across its outputs', () => {
    const runExample = (...args: string[]): unknown => {
      const result = spawnSync(EXAMPLE, args, { encoding: 'utf8' });
      expect(result.status).toBe(0);
      return JSON.parse(result.stdout);
    };
    const description = runExample('describe') as { contributions: { kind: string; view?: string }[] };
    const primitives = description.contributions.flatMap(({ view }) =>
      view === undefined ? [] : (runExample('status', '--view', view) as { primitives: { type: string }[] }).primitives,
    );

    const primitiveSchemas = readdirSync(join(protocolDir, 'schemas', 'primitives')).sort();
    expect(primitiveSchemas.length).toBeGreaterThan(0);
    expect([...new Set(primitives.map((primitive) => `${primitive.type}.schema.json`))].sort()).toEqual(primitiveSchemas);

    const describeSchema = readJson(join(protocolDir, 'schemas', 'describe.schema.json')) as {
      properties: { contributions: { items: { properties: { kind: { enum: string[] } } } } };
    };
    const kinds = describeSchema.properties.contributions.items.properties.kind.enum;
    expect([...new Set(description.contributions.map((contribution) => contribution.kind))].sort()).toEqual([...kinds].sort());
  });
});

describe('plugin-check on each invalid fixture', () => {
  const invalid = readdirSync(join(protocolDir, 'fixtures', 'invalid')).sort();
  const describeFixtures = invalid.filter((file) => file.startsWith('describe.'));
  const statusFixtures = invalid.filter((file) => file.startsWith('status.'));

  it('finds describe and status fixtures to run', () => {
    expect(describeFixtures.length).toBeGreaterThan(0);
    expect(statusFixtures.length).toBeGreaterThan(0);
  });

  it.each(describeFixtures)('exits 1 when describe prints %s', (file) => {
    const fixture = JSON.stringify(readFixture('invalid', file));
    const result = pluginCheck([printingStub(fixture, JSON.stringify(EMPTY_STATUS))]);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(/^describe - \/\S* \S/);
  });

  it.each(statusFixtures)('exits 1 when status prints %s', (file) => {
    const fixture = JSON.stringify(readFixture('invalid', file));
    const result = pluginCheck([printingStub(JSON.stringify(DESCRIBE_ONE_VIEW), fixture)]);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(new RegExp(`^status ${STUB_VIEW} /\\S* \\S`));
  });
});

describe('plugin-check protocol versions', () => {
  const RUN_STATUS = { primitives: [], actions: [{ label: 'Build', target: { run: 'build' } }] };

  it.each([
    ['2', 2],
    ['a string', '1'],
    ['missing', undefined],
  ])('exits 1, running no status, when describe declares a version that is %s', (_case, version) => {
    const describeOut = { ...DESCRIBE_ONE_VIEW, protocolVersion: version };
    const result = pluginCheck([printingStub(JSON.stringify(describeOut), '[]')]);
    expect(result).toEqual({ status: 1, stdout: '', stderr: 'describe - /protocolVersion must be one of [0,1]\n' });
  });

  it('checks describe and a page status of a plugin that declares version 1 against the version 1 schemas', () => {
    // No actions, so no sample job to run. Only the version 1 page schema allows 3 actions.
    const describeOut = { ...DESCRIBE_ONE_VIEW, protocolVersion: 1, actions: [] };
    const actions = ['One', 'Two', 'Three'].map((label) => ({ label, target: { page: 'stub' } }));
    const result = pluginCheck([printingStub(JSON.stringify(describeOut), JSON.stringify({ protocolVersion: 1, primitives: [], actions }))]);
    expect(result).toEqual({ status: 0, stdout: 'plugin-check: describe and 1 status run(s) pass.\n', stderr: '' });
  });

  it('checks status against the version describe declared, not the one status declares', () => {
    const result = pluginCheck([printingStub(JSON.stringify(DESCRIBE_ONE_VIEW), JSON.stringify({ ...RUN_STATUS, protocolVersion: 1 }))]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`status ${STUB_VIEW} /protocolVersion must equal 0\n`);
  });

  it('refuses a version 1 describe that breaks the version 1 schema', () => {
    const describeOut = { ...DESCRIBE_ONE_VIEW, protocolVersion: 1, actions: [{ id: 'build', label: 'Build' }] };
    const result = pluginCheck([printingStub(JSON.stringify(describeOut), '[]')]);
    expect(result).toEqual({ status: 1, stdout: '', stderr: 'describe - /actions/0/scope is required\n' });
  });
});

describe('plugin-check output', () => {
  it('prints one line per schema error with verb, view id, path and message', () => {
    const result = pluginCheck([printingStub(JSON.stringify(readFixture('invalid', 'describe.secret-field.json')), '')]);
    expect(result.status).toBe(1);
    expect(result.stderr).toBe(
      [
        'describe - /settingsFields/0/type must be one of ["text","boolean","number","select"]',
        'describe - /settingsFields/0 must match exactly one oneOf schema, matched 0',
        '',
      ].join('\n'),
    );
  });

  it('prints (root) for an error on the whole output', () => {
    const result = pluginCheck([printingStub(JSON.stringify(DESCRIBE_ONE_VIEW), '[]')]);
    expect(result).toMatchObject({ status: 1, stderr: `status ${STUB_VIEW} (root) expected object, got array\n` });
  });

  it('escapes control characters in a key the plugin chose, so each error stays on one line', () => {
    const status = { ...EMPTY_STATUS, 'a\nb\u001b[31m\u009b1m\u007f': 1 };
    const result = pluginCheck([printingStub(JSON.stringify(DESCRIBE_ONE_VIEW), JSON.stringify(status))]);
    expect(result).toMatchObject({
      status: 1,
      stderr: `status ${STUB_VIEW} /a\\u000ab\\u001b[31m\\u009b1m\\u007f is not allowed\n`,
    });
  });

  it('runs no status after describe fails the schema', () => {
    const describeOut = { ...DESCRIBE_ONE_VIEW, capabilities: undefined };
    const result = pluginCheck([printingStub(JSON.stringify(describeOut), '[]')]);
    expect(result).toMatchObject({ status: 1, stderr: 'describe - /capabilities is required\n' });
  });

  it('checks every view, not only the first one that fails', () => {
    const describeOut = {
      ...DESCRIBE_ONE_VIEW,
      contributions: [
        { kind: 'nav.page', id: 'one', title: 'One', view: 'one' },
        { kind: 'nav.page', id: 'two', title: 'Two', view: 'two' },
      ],
    };
    const result = pluginCheck([printingStub(JSON.stringify(describeOut), '{}')]);
    expect(result.status).toBe(1);
    expect(result.stderr).toBe(
      ['status one /protocolVersion is required', 'status one /primitives is required', 'status two /protocolVersion is required', 'status two /primitives is required', ''].join('\n'),
    );
  });
});

describe('plugin-check runs', () => {
  /** A stub that records each argv as a JSON line in `log`, then prints valid output. */
  function recordingStub(log: string, contributions: unknown[], folder?: string): string {
    const describeOut = JSON.stringify({ ...DESCRIBE_ONE_VIEW, contributions });
    return writeStub(
      [
        "import { appendFileSync } from 'node:fs';",
        `appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');`,
        `process.stdout.write(process.argv[2] === 'describe' ? ${JSON.stringify(describeOut)} : ${JSON.stringify(JSON.stringify(EMPTY_STATUS))});`,
      ].join('\n'),
      folder,
    );
  }

  const readLog = (log: string): string[][] =>
    readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string[]);

  const contributions = [
    { kind: 'repo.card', id: 'card', title: 'Card', view: 'card-view' },
    { kind: 'repo.page', id: 'page', title: 'Page', view: 'page-view' },
    { kind: 'nav.page', id: 'nav', title: 'Nav', view: 'nav-view' },
    { kind: 'settings.section', id: 'settings', title: 'Settings', view: 'settings-view' },
    { kind: 'settings.section', id: 'no-view', title: 'No view' },
  ];

  it('runs describe, then status for each view, with --repo only for repo.card and repo.page', () => {
    const log = join(tempDir(), 'argv.log');
    const missing = '/no/such/repo';
    const result = pluginCheck([recordingStub(log, contributions), '--repo', missing]);
    expect(result).toEqual({ status: 0, stdout: 'plugin-check: describe and 4 status run(s) pass.\n', stderr: '' });
    expect(readLog(log)).toEqual([
      ['describe'],
      ['status', '--view', 'card-view', '--repo', missing],
      ['status', '--view', 'page-view', '--repo', missing],
      ['status', '--view', 'nav-view'],
      ['status', '--view', 'settings-view'],
    ]);
  });

  it('defaults --repo to the real path of the working directory', () => {
    const log = join(tempDir(), 'argv.log');
    const cwd = tempDir();
    expect(pluginCheck([recordingStub(log, contributions.slice(0, 1))], cwd).status).toBe(0);
    expect(readLog(log)).toEqual([['describe'], ['status', '--view', 'card-view', '--repo', realpathSync(cwd)]]);
  });

  it('starts the command without a shell, so shell characters in its path stay literal', () => {
    const log = join(tempDir(), 'argv.log');
    const stub = recordingStub(log, [], 'a b;$(exit 7)`x`');
    expect(pluginCheck([stub]).status).toBe(0);
    expect(readLog(log)).toEqual([['describe']]);
  });

  it('resolves a relative command against the working directory', () => {
    const stub = printingStub(JSON.stringify(DESCRIBE_ONE_VIEW), JSON.stringify(EMPTY_STATUS));
    expect(pluginCheck(['./stub.mjs'], join(stub, '..')).status).toBe(0);
  });

  it.each([
    ['prints stdout that is not JSON', "process.stdout.write('not json');", 'describe - printed stdout that is not JSON\n'],
    ['prints nothing', '', 'describe - printed stdout that is not JSON\n'],
    [
      'exits non-zero after printing valid output',
      `process.stdout.write(${JSON.stringify(JSON.stringify(DESCRIBE_ONE_VIEW))}); process.exitCode = 3;`,
      'describe - exited with code 3\n',
    ],
    ['is killed by a signal', "process.kill(process.pid, 'SIGKILL');", 'describe - was killed by SIGKILL\n'],
  ])('exits 1 when describe %s', (_case, body, stderr) => {
    expect(pluginCheck([writeStub(body)])).toEqual({ status: 1, stdout: '', stderr });
  });

  it('exits 1 when status fails to run, naming the view', () => {
    const body = `process.stdout.write(process.argv[2] === 'describe' ? ${JSON.stringify(JSON.stringify(DESCRIBE_ONE_VIEW))} : 'oops');`;
    expect(pluginCheck([writeStub(body)])).toEqual({ status: 1, stdout: '', stderr: `status ${STUB_VIEW} printed stdout that is not JSON\n` });
  });

  it('passes the plugin stderr through', () => {
    const body = `process.stderr.write('note from plugin\\n'); process.stdout.write(${JSON.stringify(JSON.stringify({ ...DESCRIBE_ONE_VIEW, contributions: [] }))});`;
    expect(pluginCheck([writeStub(body)])).toMatchObject({ status: 0, stderr: 'note from plugin\n' });
  });

  it('exits 1 when the command does not exist', () => {
    const result = pluginCheck([join(tempDir(), 'missing-plugin')]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/^describe - could not run: .*ENOENT/);
  });

  it('exits 1 with the error when it cannot read the working directory to default --repo', () => {
    const cwd = tempDir();
    // A child that deletes its own working directory, then starts plugin-check from it.
    const script = [
      "const { spawnSync } = require('node:child_process');",
      "const { rmSync } = require('node:fs');",
      `process.chdir(${JSON.stringify(cwd)});`,
      `rmSync(${JSON.stringify(cwd)}, { recursive: true });`,
      `const r = spawnSync(${JSON.stringify(PLUGIN_CHECK)}, [${JSON.stringify(EXAMPLE)}], { encoding: 'utf8' });`,
      'process.stdout.write(JSON.stringify({ status: r.status, stderr: r.stderr }));',
    ].join('\n');
    const result = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
    const inner = JSON.parse(result.stdout) as { status: number; stderr: string };
    expect(inner.status).toBe(1);
    expect(inner.stderr).toMatch(/^plugin-check: Error: ENOENT/);
  });

  it('exits 1 when a run lasts longer than 10 seconds, and stops it then', () => {
    const started = Date.now();
    const result = pluginCheck([writeStub("process.on('SIGTERM', () => {});\nsetTimeout(() => {}, 60_000);")]);
    const elapsed = Date.now() - started;
    expect(result).toEqual({ status: 1, stdout: '', stderr: 'describe - ran longer than 10000 ms\n' });
    expect(elapsed).toBeGreaterThanOrEqual(10_000);
    expect(elapsed).toBeLessThan(25_000);
  });

  it.each([[[]], [['--repo', '/x']], [['./p', '--repo']], [['./p', '--view', 'x']], [['./p', '--repo', '/x', 'extra']], [['']]])(
    'exits 2 with the usage line for arguments %j',
    (args) => {
      expect(pluginCheck(args)).toEqual({ status: 2, stdout: '', stderr: 'usage: plugin-check <command> [--repo <dir>]\n' });
    },
  );
});

describe('plugin-check sample job', () => {
  const JOB_ID = 'job-1';
  const SAMPLE = { id: 'sample', label: 'Sample', scope: 'repo', sample: true };
  const event = (seq: number, payload: Record<string, unknown>) =>
    JSON.stringify({ seq, time: '2026-12-06T10:00:00Z', jobId: JOB_ID, ...payload });
  const LOG = event(1, { kind: 'log', line: 'Starting.' });
  const DECISION = event(2, {
    kind: 'decision',
    decision: {
      type: 'decision',
      id: 'gate',
      title: 'Finish?',
      summary: 'Pick one.',
      options: [
        { id: 'keep', label: 'Keep' },
        { id: 'drop', label: 'Drop' },
      ],
    },
  });
  const DONE = event(3, { kind: 'done', outcome: 'done', summary: 'Kept.' });

  interface JobStub {
    /** The describe's `actions`. */
    actions?: unknown[];
    /** The describe's `contributions`. */
    contributions?: unknown[];
    protocolVersion?: number;
    /** What `status` prints, for every view. */
    status?: string;
    /** What `status` prints when its argv holds `--input`. Defaults to `status`. */
    statusWithInput?: string;
    /** What `run` prints. */
    run?: string;
    /** The lines `events` prints, every call, before and after `answer` runs. */
    before?: string[];
    after?: string[];
    /** What `answer` prints. */
    answer?: string;
    /** The exit codes of `run`, `events` and `answer`. */
    runExit?: number;
    eventsExit?: number;
    answerExit?: number;
  }

  /**
   * Writes a plugin that answers every verb from `stub`. It ignores `--after`
   * and prints all its lines on every `events` call. It logs each call's time
   * and argv to the returned `log` file.
   */
  function jobStub(stub: JobStub): { command: string; log: string } {
    const dir = tempDir();
    const config = {
      log: join(dir, 'calls.log'),
      answered: join(dir, 'answered'),
      describe: JSON.stringify({
        ...DESCRIBE_ONE_VIEW,
        protocolVersion: stub.protocolVersion ?? 1,
        contributions: stub.contributions ?? [],
        actions: stub.actions ?? [SAMPLE],
      }),
      status: stub.status ?? '',
      statusWithInput: stub.statusWithInput ?? stub.status ?? '',
      run: stub.run ?? JSON.stringify({ protocolVersion: 1, jobId: JOB_ID }),
      before: stub.before ?? [LOG, DECISION],
      after: stub.after ?? [LOG, DECISION, DONE],
      answer: stub.answer ?? JSON.stringify({ protocolVersion: 1 }),
      runExit: stub.runExit ?? 0,
      eventsExit: stub.eventsExit ?? 0,
      answerExit: stub.answerExit ?? 0,
    };
    const command = writeStub(
      [
        "import { appendFileSync, existsSync, writeFileSync } from 'node:fs';",
        `const c = ${JSON.stringify(config)};`,
        'const [verb] = process.argv.slice(2);',
        "appendFileSync(c.log, JSON.stringify({ at: Date.now(), argv: process.argv.slice(2) }) + '\\n');",
        "if (verb === 'describe') process.stdout.write(c.describe);",
        "else if (verb === 'status') process.stdout.write(process.argv.includes('--input') ? c.statusWithInput : c.status);",
        "else if (verb === 'run') { process.stdout.write(c.run); process.exitCode = c.runExit; }",
        "else if (verb === 'answer') { writeFileSync(c.answered, ''); process.stdout.write(c.answer); process.exitCode = c.answerExit; }",
        "else if (verb === 'events') {",
        "  for (const line of existsSync(c.answered) ? c.after : c.before) process.stdout.write(line + '\\n');",
        '  process.exitCode = c.eventsExit;',
        '} else process.exitCode = 2;',
      ].join('\n'),
    );
    return { command, log: config.log };
  }

  const readCalls = (log: string): { at: number; argv: string[] }[] =>
    readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { at: number; argv: string[] });

  /** The `--repo` folder plugin-check gave `run`. */
  const repoOf = (log: string): string => {
    const runArgv = readCalls(log).find((call) => call.argv[0] === 'run')!.argv;
    expect(runArgv.slice(0, 3)).toEqual(['run', 'sample', '--repo']);
    return runArgv[3]!;
  };

  const SHORT = { PLUGIN_CHECK_JOB_TIMEOUT_MS: '500' };

  it('runs the sample with a temp --repo, polls events after the highest seq, answers the first option and stops at done', () => {
    const { command, log } = jobStub({});
    const result = pluginCheck([command, '--repo', '/no/such/repo']);
    expect(result).toEqual({ status: 0, stdout: 'plugin-check: describe, 0 status run(s) and the sample job pass.\n', stderr: '' });

    const calls = readCalls(log);
    const argvs = calls.map((call) => call.argv);
    expect(argvs[0]).toEqual(['describe']);
    const [, runArgv, ...rest] = argvs;
    expect(runArgv!.slice(0, 3)).toEqual(['run', 'sample', '--repo']);
    const repo = runArgv![3]!;
    expect(runArgv).toHaveLength(4);
    // A new temp folder by its real path, removed by the end, and never the --repo given.
    expect(repo.startsWith(join(realpathSync(tmpdir()), 'plugin-check-repo-'))).toBe(true);
    expect(existsSync(repo)).toBe(false);
    expect(rest).toEqual([
      ['events', '--job', JOB_ID, '--after', '0'],
      ['answer', '--job', JOB_ID, '--decision', 'gate', '--choice', 'keep'],
      ['events', '--job', JOB_ID, '--after', '2'],
    ]);
  });

  it('waits about 200 ms between events calls', () => {
    const { command, log } = jobStub({ before: [LOG], after: [] });
    // The job never reaches a decision, so plugin-check polls until the limit.
    expect(pluginCheck([command], undefined, { PLUGIN_CHECK_JOB_TIMEOUT_MS: '1000' }).status).toBe(1);
    const events = readCalls(log).filter((call) => call.argv[0] === 'events');
    expect(events.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < events.length; i += 1) expect(events[i]!.at - events[i - 1]!.at).toBeGreaterThanOrEqual(190);
    expect(events.map((call) => call.argv[4])).toEqual(['0', ...events.slice(1).map(() => '1')]);
  });

  it('runs an action with scope none without --repo, and stops at a done that comes before any decision', () => {
    const { command, log } = jobStub({ actions: [{ ...SAMPLE, scope: 'none' }], before: [LOG, event(2, { kind: 'done', outcome: 'failed', summary: 'x' })] });
    expect(pluginCheck([command])).toMatchObject({ status: 0, stderr: '' });
    expect(readCalls(log).map((call) => call.argv)).toEqual([
      ['describe'],
      ['run', 'sample'],
      ['events', '--job', JOB_ID, '--after', '0'],
    ]);
  });

  it('runs no job for a version 0 plugin, even one whose describe carries a sample action', () => {
    const { command, log } = jobStub({ protocolVersion: 0 });
    expect(pluginCheck([command])).toEqual({ status: 0, stdout: 'plugin-check: describe and 0 status run(s) pass.\n', stderr: '' });
    expect(readCalls(log).map((call) => call.argv)).toEqual([['describe']]);
  });

  it.each([
    ['no action', [{ ...SAMPLE, sample: undefined }, { id: 'other', label: 'Other', scope: 'none', sample: false }], 0],
    ['two actions', [SAMPLE, { ...SAMPLE, id: 'other' }], 2],
  ])('exits 1, running no job, when %s is marked sample', (_case, actions, count) => {
    const { command, log } = jobStub({ actions });
    expect(pluginCheck([command])).toEqual({
      status: 1,
      stdout: '',
      stderr: `describe - /actions must mark exactly one action "sample": true, but ${count} do\n`,
    });
    expect(readCalls(log).map((call) => call.argv)).toEqual([['describe']]);
  });

  describe('on each version 1 invalid job verb fixture', () => {
    const invalid = readdirSync(join(protocolDir, 'fixtures', 'v1', 'invalid')).sort();
    const fixture = (file: string): string => JSON.stringify(readJson(join(protocolDir, 'fixtures', 'v1', 'invalid', file)));
    const byVerb = (verb: string) => invalid.filter((file) => file.startsWith(`${verb}.`));

    it('finds a fixture for each job verb plugin-check calls', () => {
      for (const verb of ['run', 'events', 'answer']) expect(byVerb(verb).length).toBeGreaterThan(0);
    });

    it.each(byVerb('run'))('exits 1 naming the mismatch when run prints %s', (file) => {
      const result = pluginCheck([jobStub({ run: fixture(file) }).command]);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toMatch(/^run sample \/\S* \S/);
    });

    it.each(byVerb('events'))('exits 1 naming the mismatch when events prints %s', (file) => {
      const result = pluginCheck([jobStub({ before: [fixture(file)] }).command]);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toMatch(new RegExp(`^events ${JOB_ID} (/\\S*|\\(root\\)) \\S`));
    });

    it.each(byVerb('answer'))('exits 1 naming the mismatch when answer prints %s', (file) => {
      const { command, log } = jobStub({ answer: fixture(file) });
      const result = pluginCheck([command]);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toMatch(new RegExp(`^answer ${JOB_ID} /\\S* \\S`));
      // It stops at the bad answer and follows the job no further.
      expect(readCalls(log).at(-1)!.argv[0]).toBe('answer');
    });
  });

  it('exits 1 when the job reaches neither a decision nor done within the limit', () => {
    const started = Date.now();
    const { command, log } = jobStub({ before: [] });
    const result = pluginCheck([command], undefined, SHORT);
    expect(result).toEqual({ status: 1, stdout: '', stderr: `events ${JOB_ID} reached no decision or done event within 500 ms\n` });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(existsSync(repoOf(log))).toBe(false);
  });

  it('exits 1 when the job does not reach done within the limit after the answer', () => {
    const result = pluginCheck([jobStub({ after: [LOG, DECISION] }).command], undefined, SHORT);
    expect(result).toEqual({ status: 1, stdout: '', stderr: `events ${JOB_ID} reached no done event within 500 ms\n` });
  });

  it('skips an event whose seq is not above the highest seen', () => {
    // A done with a lower seq than the log before it doesn't end the job.
    const result = pluginCheck([jobStub({ before: [event(5, { kind: 'log', line: 'x' }), DONE] }).command], undefined, SHORT);
    expect(result).toEqual({ status: 1, stdout: '', stderr: `events ${JOB_ID} reached no decision or done event within 500 ms\n` });
  });

  it.each([
    ['run exits non-zero', { runExit: 5 }, 'run sample exited with code 5\n'],
    ['run prints stdout that is not JSON', { run: 'oops' }, 'run sample printed stdout that is not JSON\n'],
    ['events exits non-zero', { eventsExit: 3 }, `events ${JOB_ID} exited with code 3\n`],
    ['events prints a line that is not JSON', { before: [LOG, 'oops'] }, `events ${JOB_ID} line 2 is not JSON\n`],
    ['answer exits non-zero', { answerExit: 4 }, `answer ${JOB_ID} exited with code 4\n`],
    ['answer prints stdout that is not JSON', { answer: 'oops' }, `answer ${JOB_ID} printed stdout that is not JSON\n`],
  ])('exits 1 and removes the temp repo when %s', (_case, stub, stderr) => {
    const { command, log } = jobStub(stub);
    expect(pluginCheck([command])).toEqual({ status: 1, stdout: '', stderr });
    const repo = repoOf(log);
    expect(repo.startsWith(join(realpathSync(tmpdir()), 'plugin-check-repo-'))).toBe(true);
    expect(existsSync(repo)).toBe(false);
  });

  it('answers only the first decision, and follows a later one through to done', () => {
    const later = event(3, { kind: 'decision', decision: { ...(JSON.parse(DECISION) as { decision: object }).decision, id: 'again' } });
    const { command, log } = jobStub({ after: [LOG, DECISION, later, event(4, { kind: 'done', outcome: 'done', summary: 'x' })] });
    expect(pluginCheck([command])).toMatchObject({ status: 0, stderr: '' });
    const answers = readCalls(log).filter((call) => call.argv[0] === 'answer');
    expect(answers.map((call) => call.argv)).toEqual([['answer', '--job', JOB_ID, '--decision', 'gate', '--choice', 'keep']]);
  });

  describe('checks against the describe', () => {
    const PAGE = { kind: 'repo.page', id: 'page', title: 'Page', view: 'page-view' };
    const NAV = { kind: 'nav.page', id: 'nav', title: 'Nav', view: 'nav-view' };
    const CARD = { kind: 'repo.card', id: 'card', title: 'Card', view: 'card-view' };
    const SETTINGS = { kind: 'settings.section', id: 'settings', title: 'Settings', view: 'settings-view' };
    const TARGET_FIELD = { id: 'target', label: 'Target', type: 'select', options: ['debug', 'release'], default: 'release' };
    const WITH_INPUT = { ...SAMPLE, inputs: [TARGET_FIELD] };
    const statusOut = (actions: unknown[], protocolVersion = 1) => JSON.stringify({ protocolVersion, primitives: [], actions });
    const go = (target: unknown) => ({ label: 'Go', target });
    const doneWith = (nextSteps: unknown[]) => event(3, { kind: 'done', outcome: 'done', summary: 'Kept.', nextSteps });

    it('exits 1 naming the field when a page preset input names a field the action does not declare', () => {
      const { command } = jobStub({ actions: [WITH_INPUT], contributions: [PAGE], status: statusOut([go({ run: 'sample', input: { colour: 'red' } })]) });
      expect(pluginCheck([command])).toEqual({
        status: 1,
        stdout: '',
        stderr: 'status page-view /actions/0/target input "colour" is not a field of action "sample"\n',
      });
    });

    it('passes a repo.page status with 3 actions, one a run target with preset input that fits its fields', () => {
      const actions = [go({ run: 'sample', input: { target: 'debug' } }), go({ run: 'sample' }), go({ page: 'page' })];
      const { command } = jobStub({ actions: [WITH_INPUT], contributions: [PAGE], status: statusOut(actions) });
      expect(pluginCheck([command])).toEqual({ status: 0, stdout: 'plugin-check: describe, 1 status run(s) and the sample job pass.\n', stderr: '' });
    });

    it.each([
      ['a select value outside its options', [PAGE], [go({ run: 'sample', input: { target: 'beta' } })], 'page-view /actions/0/target input "target" must be one of ["debug","release"]'],
      ['a value of another type', [PAGE], [go({ run: 'sample', input: { target: 1 } })], 'page-view /actions/0/target input "target" must be a string for a select field, got number'],
      ['a run id that names no action', [PAGE], [go({ page: 'page' }), go({ run: 'nope' })], 'page-view /actions/1/target run "nope" names no declared action'],
      ['a page id that names no page', [CARD], [go({ page: 'missing' })], 'card-view /actions/0/target page "missing" names no repo.page or nav.page contribution'],
      ['a repo action on a nav.page', [NAV], [go({ run: 'sample' })], 'nav-view /actions/0/target run "sample" has scope "repo", but this place needs "none"'],
      [
        'a repo action on a view that backs a repo.page and a nav.page',
        [PAGE, { ...NAV, view: 'page-view' }],
        [go({ run: 'sample' })],
        'page-view /actions/0/target run "sample" has scope "repo", but this place needs "none"',
      ],
      ['3 actions on a repo.card', [CARD], [go({ page: 'card' }), go({ page: 'card' }), go({ page: 'card' })], 'card-view /actions must have at most 2 items'],
      [
        '3 actions on a view that backs a repo.card and a repo.page',
        [CARD, { ...PAGE, view: 'card-view' }],
        [go({ page: 'page' }), go({ page: 'page' }), go({ page: 'page' })],
        'card-view /actions must have at most 2 items',
      ],
      ['any action on a view only a settings.section backs', [SETTINGS], [go({ run: 'sample' })], 'settings-view /actions the view backs no repo.card, repo.page or nav.page, so it can have no actions'],
    ])('exits 1 for %s', (_case, contributions, actions, line) => {
      const { command } = jobStub({ actions: [WITH_INPUT], contributions, status: statusOut(actions) });
      const result = pluginCheck([command]);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr.split('\n')).toContain(`status ${line}`);
    });

    it('checks a version 0 repo.page view against the one version 0 status schema, which allows 2 actions', () => {
      const actions = [go({ page: 'page' }), go({ page: 'page' }), go({ page: 'page' })];
      const { command } = jobStub({ protocolVersion: 0, contributions: [PAGE], status: statusOut(actions, 0) });
      const result = pluginCheck([command]);
      expect(result.status).toBe(1);
      expect(result.stderr.split('\n')).toContain('status page-view /actions must have at most 2 items');
    });

    it('checks a version 0 settings.section view with a page target, which fits either place', () => {
      const { command } = jobStub({ protocolVersion: 0, contributions: [SETTINGS, NAV], status: statusOut([go({ page: 'missing' })], 0) });
      const result = pluginCheck([command]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('status settings-view /actions/0/target page "missing" names no repo.page or nav.page contribution\n');
    });

    it('exits 1, running nothing more, when a select default is not one of its options', () => {
      const { command, log } = jobStub({ actions: [{ ...WITH_INPUT, inputs: [{ ...TARGET_FIELD, default: 'beta' }] }], contributions: [PAGE] });
      expect(pluginCheck([command])).toEqual({
        status: 1,
        stdout: '',
        stderr: 'describe - /actions/0/inputs/0/default "beta" is not one of ["debug","release"]\n',
      });
      expect(readCalls(log).map((call) => call.argv)).toEqual([['describe']]);
    });

    it.each([
      ['names no action', [SAMPLE], [go({ run: 'nope' })], '/nextSteps/0/target run "nope" names no declared action'],
      [
        'runs a no-repo action after a repo job',
        [SAMPLE, { id: 'other', label: 'Other', scope: 'none' }],
        [go({ run: 'sample' }), go({ run: 'other' })],
        '/nextSteps/1/target run "other" has scope "none", but this place needs "repo"',
      ],
      ['presets an undeclared field', [WITH_INPUT], [go({ run: 'sample', input: { colour: 'red' } })], '/nextSteps/0/target input "colour" is not a field of action "sample"'],
    ])('exits 1 when a done next step %s', (_case, actions, steps, line) => {
      const { command } = jobStub({ actions, after: [LOG, DECISION, doneWith(steps)] });
      expect(pluginCheck([command])).toEqual({ status: 1, stdout: '', stderr: `events ${JOB_ID} ${line}\n` });
    });

    it('checks next steps against the sample action scope, so a no-repo job may run itself again', () => {
      const { command } = jobStub({ actions: [{ ...SAMPLE, scope: 'none' }], before: [LOG, doneWith([go({ run: 'sample' })])] });
      expect(pluginCheck([command])).toMatchObject({ status: 0, stderr: '' });
    });

    it('passes a done event whose next steps fit', () => {
      const { command } = jobStub({ actions: [WITH_INPUT], after: [LOG, DECISION, doneWith([go({ run: 'sample', input: { target: 'debug' } })])] });
      expect(pluginCheck([command])).toMatchObject({ status: 0, stderr: '' });
    });

    // ADR-0068 clause 2: list item targets get the same checks as action targets.
    const rows = (...targets: unknown[]) => ({
      type: 'list',
      groups: [{ items: [{ title: 'Plain' }, ...targets.map((target) => ({ title: 'Row', target }))] }],
    });
    const statusWithRows = (...targets: unknown[]) => JSON.stringify({ protocolVersion: 1, primitives: [rows(...targets)] });
    const messageWith = (...targets: unknown[]) =>
      event(3, { kind: 'message', message: { id: 'm1', from: 'plugin', time: '2026-12-06T10:00:00Z', body: [rows(...targets)] } });

    it('passes a repo.page status and a message whose list rows hold backed targets', () => {
      const targets = [{ page: 'page' }, { run: 'sample' }, { run: 'sample', input: { target: 'debug' } }];
      const { command } = jobStub({
        actions: [WITH_INPUT],
        contributions: [PAGE],
        status: statusWithRows(...targets),
        after: [LOG, DECISION, messageWith(...targets), event(4, { kind: 'done', outcome: 'done', summary: 'x' })],
      });
      expect(pluginCheck([command])).toEqual({
        status: 0,
        stdout: 'plugin-check: describe, 1 status run(s) and the sample job pass.\nplugin-check: the status runs cover a list item target.\n',
        stderr: '',
      });
    });

    // ADR-0067 clause 6: a page that declares inputs runs without and with them.
    describe('on pages that declare inputs', () => {
      const REPO = '/no/such/repo';
      const PAGE_IN = { ...PAGE, inputs: ['task', 'filter'] };
      const NAV_IN = { ...NAV, inputs: ['task'] };
      const NONE_DECLARED = { kind: 'nav.page', id: 'other', title: 'Other', view: 'other-view', inputs: [] };
      const EMPTY = JSON.stringify({ protocolVersion: 1, primitives: [] });

      it('runs each status once without --input and once with every declared key after --view and --repo', () => {
        const { command, log } = jobStub({ actions: [], contributions: [PAGE_IN, NAV_IN, NONE_DECLARED, { ...NAV, id: 'plain', view: 'plain-view' }], status: EMPTY });
        expect(pluginCheck([command, '--repo', REPO])).toEqual({
          status: 0,
          stdout: 'plugin-check: describe and 6 status run(s) pass.\nplugin-check: the status runs cover a page with inputs.\n',
          stderr: '',
        });
        expect(readCalls(log).map((call) => call.argv)).toEqual([
          ['describe'],
          ['status', '--view', 'page-view', '--repo', REPO],
          ['status', '--view', 'page-view', '--repo', REPO, '--input', '{"task":"sample","filter":"sample"}'],
          ['status', '--view', 'nav-view'],
          ['status', '--view', 'nav-view', '--input', '{"task":"sample"}'],
          ['status', '--view', 'other-view'],
          ['status', '--view', 'plain-view'],
        ]);
      });

      it.each([
        ['the run with --input', EMPTY, '{}', 'status page-view --input /protocolVersion is required'],
        ['the run without --input', '{}', EMPTY, 'status page-view /protocolVersion is required'],
      ])('exits 1 when only %s fails the schema', (_case, status, statusWithInput, line) => {
        const { command, log } = jobStub({ actions: [], contributions: [PAGE_IN], status, statusWithInput });
        const result = pluginCheck([command]);
        expect(result.status).toBe(1);
        expect(result.stdout).toBe('');
        expect(result.stderr.split('\n')).toContain(line);
        expect(readCalls(log).filter((call) => call.argv[0] === 'status')).toHaveLength(2);
      });

      it('checks the targets of the run with --input against the describe', () => {
        const { command } = jobStub({ actions: [], contributions: [PAGE_IN], status: EMPTY, statusWithInput: statusWithRows({ run: 'nope' }) });
        expect(pluginCheck([command])).toEqual({
          status: 1,
          stdout: '',
          stderr: 'status page-view --input /primitives/0/groups/0/items/1/target run "nope" names no declared action\n',
        });
      });
    });

    it.each([
      ['a run id that names no action', [PAGE], { run: 'nope' }, 'page-view /primitives/0/groups/0/items/1/target run "nope" names no declared action'],
      ['a repo action on a nav.page', [NAV], { run: 'sample' }, 'nav-view /primitives/0/groups/0/items/1/target run "sample" has scope "repo", but this place needs "none"'],
      [
        'a page input the page does not declare',
        [PAGE],
        { page: 'page', input: { task: 't-1' } },
        'page-view /primitives/0/groups/0/items/1/target input "task" is not an input of page "page"',
      ],
    ])('exits 1 for a status list row with %s', (_case, contributions, target, line) => {
      const { command } = jobStub({ actions: [WITH_INPUT], contributions, status: statusWithRows(target) });
      const result = pluginCheck([command]);
      expect(result.status).toBe(1);
      expect(result.stderr.split('\n')).toContain(`status ${line}`);
    });

    it('exits 1 when a message list row names an action of the wrong scope for the job', () => {
      const { command } = jobStub({
        actions: [SAMPLE, { id: 'other', label: 'Other', scope: 'none' }],
        after: [LOG, DECISION, messageWith({ run: 'other' })],
      });
      expect(pluginCheck([command])).toEqual({
        status: 1,
        stdout: '',
        stderr: `events ${JOB_ID} /message/body/0/groups/0/items/1/target run "other" has scope "none", but this place needs "repo"\n`,
      });
    });
  });

  it.each(['0', 'abc', '-5', ''])('exits 2, running nothing, when PLUGIN_CHECK_JOB_TIMEOUT_MS is %j', (value) => {
    const { command, log } = jobStub({});
    expect(pluginCheck([command], undefined, { PLUGIN_CHECK_JOB_TIMEOUT_MS: value })).toEqual({
      status: 2,
      stdout: '',
      stderr: 'plugin-check: PLUGIN_CHECK_JOB_TIMEOUT_MS must be a whole number of milliseconds above 0\n',
    });
    expect(existsSync(log)).toBe(false);
  });
});
