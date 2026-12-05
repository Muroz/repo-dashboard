import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createValidator, loadSchemas } from '../../protocol/validate.mjs';

const protocolDir = fileURLToPath(new URL('../../protocol/', import.meta.url));
const pluginDir = join(protocolDir, 'examples', 'example-plugin');
const pluginPath = join(pluginDir, 'plugin.mjs');
const validate = createValidator(loadSchemas(join(protocolDir, 'schemas')));

const PRIMITIVE_TYPES = readdirSync(join(protocolDir, 'schemas', 'primitives'))
  .map((file) => file.replace('.schema.json', ''))
  .sort();

interface Contribution {
  kind: string;
  id: string;
  view?: string;
  statusOnRefresh?: boolean;
  when?: { files: string[] };
}

interface StatusOutput {
  primitives: { type: string; groups?: { items: { title: string }[] }[] }[];
  actions?: { label: string; target: { page: string } }[];
}

const manifest = JSON.parse(readFileSync(join(pluginDir, 'dashboard-plugin.json'), 'utf8')) as {
  command: string;
  contributions: Contribution[];
} & Record<string, unknown>;

const views = manifest.contributions.flatMap((contribution) => (contribution.view ? [contribution.view] : []));

function contributionOf(kind: string): Contribution {
  const found = manifest.contributions.find((contribution) => contribution.kind === kind);
  if (!found) throw new Error(`The manifest has no ${kind} contribution`);
  return found;
}

/** Runs the plugin file itself, so the shebang and the executable bit are part of what runs. */
function run(...args: string[]) {
  const result = spawnSync(pluginPath, args, { encoding: 'utf8' });
  if (result.error) throw result.error;
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

function status(view: string, ...extra: string[]): StatusOutput {
  const result = run('status', '--view', view, ...extra);
  expect(result).toMatchObject({ code: 0, stderr: '' });
  const output = JSON.parse(result.stdout) as unknown;
  expect(validate('status.schema.json', output)).toEqual([]);
  return output as StatusOutput;
}

function listTitles(output: StatusOutput): string[] {
  return output.primitives
    .filter((primitive) => primitive.type === 'list')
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
  it('passes manifest.schema.json and names plugin.mjs as its command', () => {
    expect(validate('manifest.schema.json', manifest)).toEqual([]);
    expect(manifest.command).toBe('plugin.mjs');
  });

  it('declares exactly one contribution of each kind', () => {
    expect(manifest.contributions.map((contribution) => contribution.kind).sort()).toEqual([
      'nav.page',
      'repo.card',
      'repo.page',
      'settings.section',
    ]);
  });

  it('has one view with statusOnRefresh false and one contribution shown only with .flows.yaml', () => {
    const quiet = manifest.contributions.filter((contribution) => contribution.statusOnRefresh === false);
    expect(quiet).toHaveLength(1);
    expect(quiet[0]?.view).toBeDefined();
    const gated = manifest.contributions.filter((contribution) => contribution.when !== undefined);
    expect(gated.map((contribution) => contribution.when)).toEqual([{ files: ['.flows.yaml'] }]);
  });
});

describe('example plugin file', () => {
  it('starts with a node shebang and is executable', () => {
    expect(readFileSync(pluginPath, 'utf8').split('\n')[0]).toBe('#!/usr/bin/env node');
    expect(statSync(pluginPath).mode & 0o111).toBe(0o111);
  });
});

describe('example plugin describe', () => {
  it('prints output that passes describe.schema.json and matches the manifest', () => {
    const result = run('describe');
    expect(result).toMatchObject({ code: 0, stderr: '' });
    const output = JSON.parse(result.stdout) as unknown;
    expect(validate('describe.schema.json', output)).toEqual([]);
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
    it(`prints output for view ${view} that passes status.schema.json`, () => {
      status(view);
    });
  }

  it('uses all seven primitive types across its views', () => {
    const used = new Set(views.flatMap((view) => status(view).primitives.map((primitive) => primitive.type)));
    expect(PRIMITIVE_TYPES).toHaveLength(7);
    expect([...used].sort()).toEqual(PRIMITIVE_TYPES);
  });

  it('gives the repo card an action that opens the repo page', () => {
    const card = contributionOf('repo.card');
    const page = contributionOf('repo.page');
    const targets = (status(card.view ?? '').actions ?? []).map((action) => action.target.page);
    expect(targets).toContain(page.id);
  });

  it('targets only its own page contributions from any action', () => {
    const pageIds = manifest.contributions
      .filter((contribution) => contribution.kind === 'repo.page' || contribution.kind === 'nav.page')
      .map((contribution) => contribution.id);
    for (const view of views) {
      for (const action of status(view).actions ?? []) expect(pageIds).toContain(action.target.page);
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
  });

  it('exits 2 with one stderr line for an unknown or missing verb', () => {
    expectUsageError(['launch'], 'usage:');
    expectUsageError([], 'usage:');
  });
});
