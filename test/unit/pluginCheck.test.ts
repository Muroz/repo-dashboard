import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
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

/** Runs plugin-check itself, so its `#!` line and executable bit are part of what runs. */
function pluginCheck(args: string[], cwd?: string) {
  const result = spawnSync(PLUGIN_CHECK, args, { encoding: 'utf8', cwd });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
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
  it('exits 0', () => {
    const result = pluginCheck([EXAMPLE]);
    expect(result).toEqual({ status: 0, stdout: 'plugin-check: describe and 3 status run(s) pass.\n', stderr: '' });
  });

  it('exits 0 with --repo set to a path that does not exist', () => {
    const missing = join(tmpdir(), `no-such-folder-${process.pid}-${Date.now()}`, 'repo');
    expect(pluginCheck([EXAMPLE, '--repo', missing])).toMatchObject({ status: 0, stderr: '' });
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

  it('checks describe and status of a plugin that declares version 1 against the version 1 schemas', () => {
    const describeOut = { ...DESCRIBE_ONE_VIEW, protocolVersion: 1, actions: [{ id: 'build', label: 'Build', scope: 'repo' }] };
    const result = pluginCheck([printingStub(JSON.stringify(describeOut), JSON.stringify({ ...RUN_STATUS, protocolVersion: 1 }))]);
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
