import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  actionTargetErrors,
  createProtocolValidator,
  createValidator,
  describeErrors,
  listTargetErrors,
  loadProtocolSchemas,
  loadSchemas,
  type ActionPlace,
  type ActionWithTarget,
  type DescribeForChecks,
  type PrimitiveWithTargets,
  type Schemas,
} from '../../protocol/validate.mjs';

const protocolDir = new URL('../../protocol/', import.meta.url);
const schemas = loadSchemas(fileURLToPath(new URL('schemas/', protocolDir)));
const validate = createValidator(schemas);

const SCHEMA_SUFFIX = '.schema.json';
const schemaNames = Object.keys(schemas).map((file) => file.slice(0, -SCHEMA_SUFFIX.length));

// The schema part may be camelCase, as in `pageInput`.
const FIXTURE_NAME = /^([a-z][A-Za-z-]*)\.([a-z0-9-]+)\.json$/;

function fixtureFiles(kind: 'valid' | 'invalid'): string[] {
  return readdirSync(new URL(`fixtures/${kind}/`, protocolDir)).sort();
}

function readFixture(kind: 'valid' | 'invalid', file: string): unknown {
  return JSON.parse(readFileSync(new URL(`fixtures/${kind}/${file}`, protocolDir), 'utf8'));
}

/**
 * The schema a fixture file belongs to, from the part of its name before the
 * first dot, so `page-status.x.json` belongs to page-status and `status.x.json`
 * to status.
 */
function schemaOf(file: string): string {
  return file.split('.')[0] ?? '';
}

/**
 * Every problem with fixture coverage: a fixture whose name breaks the
 * `<schema>.<case>.json` form or names no schema, and a schema with no valid
 * or no invalid fixture.
 */
function coverageProblems(names: string[], valid: string[], invalid: string[]): string[] {
  const problems: string[] = [];
  for (const [kind, files] of [['valid', valid], ['invalid', invalid]] as const) {
    for (const file of files) {
      if (!FIXTURE_NAME.test(file)) problems.push(`${kind}/${file} is not named <schema>.<case>.json`);
      else if (!names.includes(schemaOf(file))) problems.push(`${kind}/${file} names no schema`);
    }
    for (const name of names) {
      if (!files.some((file) => schemaOf(file) === name)) problems.push(`${name} has no ${kind} fixture`);
    }
  }
  return problems;
}

// The error paths each invalid fixture must produce, so a fixture can't pass
// this test by failing for a reason other than the one its name gives.
const expectedErrorPaths: Record<string, string[]> = {
  'badge.tone.json': ['/tone'],
  'code.no-text.json': ['/text'],
  'describe.bad-id.json': ['/id'],
  'describe.capability-missing.json': ['/capabilities/usesNetwork'],
  'describe.capability-string.json': ['/capabilities/writesFiles'],
  'describe.duplicate-contribution-id.json': ['/contributions/1/id'],
  'describe.duplicate-field-id.json': ['/settingsFields/1/id'],
  'describe.no-settings-fields.json': ['/settingsFields'],
  'describe.protocol-version.json': ['/protocolVersion'],
  'describe.refresh-string.json': ['/contributions/0/statusOnRefresh'],
  'describe.secret-field.json': ['/settingsFields/0/type', '/settingsFields/0'],
  'describe.select-no-options.json': ['/settingsFields/0'],
  'describe.text-options.json': ['/settingsFields/0'],
  'describe.unknown-kind.json': ['/contributions/0/kind'],
  'describe.when-path.json': ['/contributions/0/when/files/0'],
  'diff.text-lines.json': ['/text'],
  'document.html.json': ['/html'],
  'list.html-field.json': ['/groups/0/items/0/html'],
  'manifest.absolute-command.json': ['/command'],
  'manifest.bad-describe.json': ['/settingsFields/0/type', '/settingsFields/0'],
  'manifest.no-command.json': ['/command'],
  'stats.value-object.json': ['/items/0/value'],
  'status.action-command.json': ['/actions/0/target/page', '/actions/0/target/command'],
  'status.action-url.json': ['/actions/0/target/page', '/actions/0/target/url'],
  'status.bad-primitive.json': ['/primitives/0'],
  'status.job-answer.json': ['/primitives', '/protocolVersion'],
  'status.job-cancel.json': ['/primitives', '/protocolVersion', '/state'],
  'status.job-events.json': ['/protocolVersion', '/primitives', '/seq', '/time', '/jobId', '/kind', '/line'],
  'status.job-message.json': ['/primitives', '/protocolVersion'],
  'status.job-run.json': ['/primitives', '/protocolVersion', '/jobId'],
  // The list branch refuses `target`, so no primitive branch matches.
  'status.list-target.json': ['/primitives/0'],
  'status.no-primitives.json': ['/primitives'],
  'status.page-input.json': ['/actions/0/target/input'],
  'status.protocol-version.json': ['/protocolVersion'],
  'status.run-target.json': ['/actions/0/target/page', '/actions/0/target/run'],
  'status.three-actions.json': ['/actions'],
  'status.unknown-primitive.json': ['/primitives/0'],
  'table.cell-object.json': ['/rows/0/1'],
};

describe('protocol schema files', () => {
  it('holds describe, status and manifest, the seven primitives under primitives/ and the v1/ folder', () => {
    expect(readdirSync(new URL('schemas/', protocolDir)).sort()).toEqual([
      'describe.schema.json',
      'manifest.schema.json',
      'primitives',
      'status.schema.json',
      'v1',
    ]);
    expect(readdirSync(new URL('schemas/primitives/', protocolDir)).sort()).toEqual(
      ['badge', 'code', 'diff', 'document', 'list', 'stats', 'table'].map((name) => `${name}${SCHEMA_SUFFIX}`),
    );
  });
});

describe('protocol fixtures', () => {
  for (const file of fixtureFiles('valid')) {
    it(`valid/${file} passes ${schemaOf(file)}${SCHEMA_SUFFIX}`, () => {
      expect(validate(`${schemaOf(file)}${SCHEMA_SUFFIX}`, readFixture('valid', file))).toEqual([]);
    });
  }

  for (const file of fixtureFiles('invalid')) {
    it(`invalid/${file} fails ${schemaOf(file)}${SCHEMA_SUFFIX} at the expected paths`, () => {
      const errors = validate(`${schemaOf(file)}${SCHEMA_SUFFIX}`, readFixture('invalid', file));
      expect(errors).not.toEqual([]);
      expect(errors.map((error) => error.path)).toEqual(expectedErrorPaths[file]);
    });
  }

  it('lists expected error paths for exactly the invalid fixtures on disk', () => {
    expect(Object.keys(expectedErrorPaths).sort()).toEqual(fixtureFiles('invalid'));
  });

  it('gives every schema a valid and an invalid fixture, and every fixture a schema', () => {
    expect(coverageProblems(schemaNames, fixtureFiles('valid'), fixtureFiles('invalid'))).toEqual([]);
  });

  it('holds the status fixtures with a url target, a command target and a third action', () => {
    const invalid = fixtureFiles('invalid');
    expect(invalid).toEqual(
      expect.arrayContaining(['status.action-url.json', 'status.action-command.json', 'status.three-actions.json']),
    );
    expect(readFixture('invalid', 'status.action-url.json')).toMatchObject({
      actions: [{ target: { url: 'https://example.com' } }],
    });
    expect(readFixture('invalid', 'status.action-command.json')).toMatchObject({
      actions: [{ target: { command: 'ls' } }],
    });
    expect(readFixture('invalid', 'status.three-actions.json')).toMatchObject({
      actions: [{}, {}, {}],
    });
  });

  it('holds a describe fixture with a secret settings field', () => {
    expect(readFixture('invalid', 'describe.secret-field.json')).toMatchObject({
      settingsFields: [{ type: 'secret' }],
    });
  });
});

describe('coverageProblems', () => {
  const names = ['badge', 'status'];
  const valid = ['badge.success.json', 'status.empty.json'];
  const invalid = ['badge.tone.json', 'status.three-actions.json'];

  it('finds nothing when every schema has both fixtures', () => {
    expect(coverageProblems(names, valid, invalid)).toEqual([]);
  });

  it('reports a schema with no valid fixture', () => {
    expect(coverageProblems(names, ['badge.success.json'], invalid)).toEqual(['status has no valid fixture']);
  });

  it('reports a schema with no invalid fixture', () => {
    expect(coverageProblems(names, valid, ['badge.tone.json'])).toEqual(['status has no invalid fixture']);
  });

  it('reports a fixture that names no schema', () => {
    expect(coverageProblems(names, [...valid, 'table.cells.json'], invalid)).toEqual([
      'valid/table.cells.json names no schema',
    ]);
  });

  it('maps a hyphenated prefix to its own schema, not to the schema its last word names', () => {
    expect(schemaOf('page-status.eight-actions.json')).toBe('page-status');
    expect(schemaOf('status.three-actions.json')).toBe('status');
    expect(coverageProblems(names, [...valid, 'page-status.x.json'], invalid)).toEqual([
      'valid/page-status.x.json names no schema',
    ]);
    expect(coverageProblems(['page-status', 'status'], ['page-status.x.json'], ['page-status.y.json'])).toEqual([
      'status has no valid fixture',
      'status has no invalid fixture',
    ]);
  });

  it('reports a fixture whose name breaks the <schema>.<case>.json form', () => {
    expect(coverageProblems(names, valid, [...invalid, 'badge.json', 'badge.Tone.json'])).toEqual([
      'invalid/badge.json is not named <schema>.<case>.json',
      'invalid/badge.Tone.json is not named <schema>.<case>.json',
    ]);
  });
});

// Rows for the rules the fixtures above don't each pin on their own.
describe('schema rules', () => {
  const describeBase = readFixture('valid', 'describe.minimal.json') as Record<string, unknown>;
  const manifestBase = readFixture('valid', 'manifest.folder.json') as Record<string, unknown>;
  const contribution = { kind: 'repo.card', id: 'card', title: 'Card' };

  it('requires every describe field', () => {
    for (const key of ['id', 'name', 'version', 'protocolVersion', 'contributions', 'settingsFields', 'capabilities']) {
      const value = { ...describeBase };
      delete value[key];
      expect(validate('describe.schema.json', value)).toEqual([{ path: `/${key}`, message: 'is required' }]);
    }
  });

  it('requires every capability as a boolean', () => {
    for (const key of ['writesFiles', 'usesNetwork', 'runsCommandsInRepos']) {
      const capabilities = { writesFiles: true, usesNetwork: true, runsCommandsInRepos: true, [key]: 1 };
      expect(validate('describe.schema.json', { ...describeBase, capabilities })).toEqual([
        { path: `/capabilities/${key}`, message: 'expected boolean, got number' },
      ]);
    }
  });

  it('accepts each contribution kind and requires kind, id and title', () => {
    for (const kind of ['repo.card', 'repo.page', 'nav.page', 'settings.section']) {
      expect(validate('describe.schema.json', { ...describeBase, contributions: [{ ...contribution, kind }] })).toEqual([]);
    }
    for (const key of ['kind', 'id', 'title']) {
      const item: Record<string, unknown> = { ...contribution };
      delete item[key];
      expect(validate('describe.schema.json', { ...describeBase, contributions: [item] })).toEqual([
        { path: `/contributions/0/${key}`, message: 'is required' },
      ]);
    }
  });

  it('accepts each settings field type and nothing else, with options on select only', () => {
    const fieldErrors = (field: Record<string, unknown>) =>
      validate('describe.schema.json', { ...describeBase, settingsFields: [{ id: 'field', label: 'Field', ...field }] });
    const noMatch = [{ path: '/settingsFields/0', message: 'must match exactly one oneOf schema, matched 0' }];

    for (const type of ['text', 'boolean', 'number']) {
      expect(fieldErrors({ type })).toEqual([]);
      expect(fieldErrors({ type, description: 'Help' })).toEqual([]);
      expect(fieldErrors({ type, options: ['a'] })).toEqual(noMatch);
    }
    expect(fieldErrors({ type: 'select', options: ['a', 'b'], description: 'Help' })).toEqual([]);
    expect(fieldErrors({ type: 'select' })).toEqual(noMatch);
    for (const type of ['secret', 'password', 'Text']) {
      expect(fieldErrors({ type }).map((error) => error.path)).toEqual(['/settingsFields/0/type', '/settingsFields/0']);
    }
  });

  it('rejects a repeated id among contributions or among settings fields', () => {
    const card = (id: string) => ({ ...contribution, id });
    const field = (id: string) => ({ id, label: 'Field', type: 'text' });
    const repeat = (path: string, first: number) => [
      { path, message: `must be unique, but item ${first} has the same value` },
    ];

    expect(validate('describe.schema.json', { ...describeBase, contributions: [card('a'), card('b')] })).toEqual([]);
    expect(validate('describe.schema.json', { ...describeBase, settingsFields: [field('a'), field('b')] })).toEqual([]);
    expect(
      validate('describe.schema.json', { ...describeBase, contributions: [card('a')], settingsFields: [field('a')] }),
    ).toEqual([]);
    expect(
      validate('describe.schema.json', { ...describeBase, contributions: [card('a'), card('b'), card('a')] }),
    ).toEqual(repeat('/contributions/2/id', 0));
    expect(
      validate('describe.schema.json', { ...describeBase, settingsFields: [field('a'), field('b'), field('b')] }),
    ).toEqual(repeat('/settingsFields/2/id', 1));
  });

  it('accepts bare top-folder names in when.files, including dotfiles', () => {
    const when = { files: ['.flows.yaml', 'package.json'] };
    expect(validate('describe.schema.json', { ...describeBase, contributions: [{ ...contribution, when }] })).toEqual([]);
  });

  it('rejects a when.files entry that is empty or holds a slash anywhere', () => {
    for (const file of ['', '/etc', 'dir/', 'a/b']) {
      const when = { files: [file] };
      expect(validate('describe.schema.json', { ...describeBase, contributions: [{ ...contribution, when }] })).toEqual([
        { path: '/contributions/0/when/files/0', message: 'must match ^[^/]+$' },
      ]);
    }
  });

  // Every place that takes an id shares one pattern and length cap.
  const idPlaces: { path: string; schema: string; build: (id: string) => unknown }[] = [
    { path: '/id', schema: 'describe', build: (id) => ({ ...describeBase, id }) },
    {
      path: '/contributions/0/id',
      schema: 'describe',
      build: (id) => ({ ...describeBase, contributions: [{ ...contribution, id }] }),
    },
    {
      path: '/contributions/0/view',
      schema: 'describe',
      build: (view) => ({ ...describeBase, contributions: [{ ...contribution, view }] }),
    },
    {
      path: '/settingsFields/0/id',
      schema: 'describe',
      build: (id) => ({ ...describeBase, settingsFields: [{ id, label: 'Field', type: 'text' }] }),
    },
    {
      path: '/actions/0/target/page',
      schema: 'status',
      build: (page) => ({ protocolVersion: 0, primitives: [], actions: [{ label: 'Open', target: { page } }] }),
    },
  ];

  for (const place of idPlaces) {
    it(`checks the id pattern and 64-character cap at ${place.path}`, () => {
      const errors = (id: string) => validate(`${place.schema}${SCHEMA_SUFFIX}`, place.build(id));
      for (const id of ['flow-detail', '0', 'a'.repeat(64)]) {
        expect(errors(id)).toEqual([]);
      }
      for (const id of ['', '-x', 'X', 'Flows', 'flows_x']) {
        expect(errors(id)).toEqual([{ path: place.path, message: 'must match ^[a-z0-9][a-z0-9-]*$' }]);
      }
      expect(errors('a'.repeat(65))).toEqual([{ path: place.path, message: 'must have at most 64 characters' }]);
    });
  }

  const badge = { type: 'badge', label: 'OK', tone: 'success' };
  const action = { label: 'Open', target: { page: 'detail' } };
  const notAllowed = (path: string) => ({ path, message: 'is not allowed' });
  const tooFewItems = (path: string) => ({ path, message: 'must have at least 1 items' });
  const tooShort = (path: string) => ({ path, message: 'must have at least 1 characters' });

  // One row per size or closed-object rule, each changing one thing in a valid value.
  const ruleRows: { name: string; schema: string; value: unknown; errors: unknown[] }[] = [
    { name: 'an empty describe name', schema: 'describe', value: { ...describeBase, name: '' }, errors: [tooShort('/name')] },
    {
      name: 'an empty describe version',
      schema: 'describe',
      value: { ...describeBase, version: '' },
      errors: [tooShort('/version')],
    },
    {
      name: 'an empty when.files',
      schema: 'describe',
      value: { ...describeBase, contributions: [{ ...contribution, when: { files: [] } }] },
      errors: [tooFewItems('/contributions/0/when/files')],
    },
    {
      name: 'a select with no options in its list',
      schema: 'describe',
      value: { ...describeBase, settingsFields: [{ id: 'sort', label: 'Sort', type: 'select', options: [] }] },
      errors: [tooFewItems('/settingsFields/0/options')],
    },
    { name: 'an empty badge label', schema: 'badge', value: { ...badge, label: '' }, errors: [tooShort('/label')] },
    {
      name: 'a badge label of 81 characters',
      schema: 'badge',
      value: { ...badge, label: 'x'.repeat(81) },
      errors: [{ path: '/label', message: 'must have at most 80 characters' }],
    },
    { name: 'stats with no items', schema: 'stats', value: { type: 'stats', items: [] }, errors: [tooFewItems('/items')] },
    {
      name: 'a table with no columns',
      schema: 'table',
      value: { type: 'table', columns: [], rows: [] },
      errors: [tooFewItems('/columns')],
    },
    {
      name: 'an empty action label',
      schema: 'status',
      value: { protocolVersion: 0, primitives: [], actions: [{ ...action, label: '' }] },
      errors: [tooShort('/actions/0/label')],
    },
    {
      name: 'an extra key at the top of status',
      schema: 'status',
      value: { protocolVersion: 0, primitives: [], html: '<b>' },
      errors: [notAllowed('/html')],
    },
    {
      name: 'an extra key on a contribution',
      schema: 'describe',
      value: { ...describeBase, contributions: [{ ...contribution, command: 'ls' }] },
      errors: [notAllowed('/contributions/0/command')],
    },
    {
      name: 'an extra key on when',
      schema: 'describe',
      value: { ...describeBase, contributions: [{ ...contribution, when: { files: ['a'], contents: 'x' } }] },
      errors: [notAllowed('/contributions/0/when/contents')],
    },
    {
      name: 'an extra capability',
      schema: 'describe',
      value: {
        ...describeBase,
        capabilities: { writesFiles: false, usesNetwork: false, runsCommandsInRepos: false, runsShell: true },
      },
      errors: [notAllowed('/capabilities/runsShell')],
    },
    {
      name: 'an extra key on a settings field',
      schema: 'describe',
      value: { ...describeBase, settingsFields: [{ id: 'f', label: 'F', type: 'text', secret: true }] },
      errors: [
        notAllowed('/settingsFields/0/secret'),
        { path: '/settingsFields/0', message: 'must match exactly one oneOf schema, matched 0' },
      ],
    },
    {
      name: 'an extra key on an action',
      schema: 'status',
      value: { protocolVersion: 0, primitives: [], actions: [{ ...action, icon: 'x' }] },
      errors: [notAllowed('/actions/0/icon')],
    },
    {
      name: 'an extra key on a list group',
      schema: 'list',
      value: { type: 'list', groups: [{ items: [{ title: 'x' }], html: '<b>' }] },
      errors: [notAllowed('/groups/0/html')],
    },
    {
      name: 'an extra key on a stats item',
      schema: 'stats',
      value: { type: 'stats', items: [{ label: 'Runs', value: 3, html: '<b>' }] },
      errors: [notAllowed('/items/0/html')],
    },
  ];

  for (const row of ruleRows) {
    it(`rejects ${row.name}`, () => {
      expect(validate(`${row.schema}${SCHEMA_SUFFIX}`, row.value)).toEqual(row.errors);
    });
  }

  it('accepts values at the edge of each size rule', () => {
    expect(validate('describe.schema.json', { ...describeBase, name: 'x', version: '1' })).toEqual([]);
    expect(
      validate('describe.schema.json', { ...describeBase, contributions: [{ ...contribution, when: { files: ['a'] } }] }),
    ).toEqual([]);
    expect(validate('badge.schema.json', { ...badge, label: 'x'.repeat(80) })).toEqual([]);
    expect(validate('badge.schema.json', { ...badge, label: 'x' })).toEqual([]);
    expect(validate('stats.schema.json', { type: 'stats', items: [{ label: 'Runs', value: '3' }] })).toEqual([]);
    expect(validate('table.schema.json', { type: 'table', columns: ['A'], rows: [] })).toEqual([]);
    expect(validate('list.schema.json', { type: 'list', groups: [{ title: 'G', items: [] }] })).toEqual([]);
    expect(validate('status.schema.json', { protocolVersion: 0, primitives: [], actions: [{ ...action, label: 'x' }] })).toEqual(
      [],
    );
  });

  it('accepts an unknown top-level key in describe output', () => {
    expect(validate('describe.schema.json', { ...describeBase, homepage: 'https://example.com' })).toEqual([]);
  });

  it('rejects a manifest command that is empty, absolute or not a string', () => {
    expect(validate('manifest.schema.json', { ...manifestBase, command: 'plugin.mjs' })).toEqual([]);
    expect(validate('manifest.schema.json', { ...manifestBase, command: '' })).toEqual([
      { path: '/command', message: 'must have at least 1 characters' },
      { path: '/command', message: 'must match ^[^/]' },
    ]);
    expect(validate('manifest.schema.json', { ...manifestBase, command: '//host/x' })).toEqual([
      { path: '/command', message: 'must match ^[^/]' },
    ]);
    expect(validate('manifest.schema.json', { ...manifestBase, command: ['bin/x'] })).toEqual([
      { path: '/command', message: 'expected string, got array' },
    ]);
  });

  it('accepts each of the seven primitives inside status', () => {
    const primitives = fixtureFiles('valid')
      .filter((file) => !['describe', 'manifest', 'status'].includes(schemaOf(file)))
      .map((file) => readFixture('valid', file));
    expect(primitives).toHaveLength(7);
    expect(validate('status.schema.json', { protocolVersion: 0, primitives })).toEqual([]);
  });

  it('accepts zero, one or two actions with a page target', () => {
    for (const count of [0, 1, 2]) {
      const actions = Array.from({ length: count }, () => ({ label: 'Open', target: { page: 'detail' } }));
      expect(validate('status.schema.json', { protocolVersion: 0, primitives: [], actions })).toEqual([]);
    }
  });

  it('accepts the action and manifest examples in SPEC.md', () => {
    const spec = readFileSync(new URL('SPEC.md', protocolDir), 'utf8');
    const blocks = [...spec.matchAll(/```json\n([\s\S]*?)```/g)].map((match) => JSON.parse(match[1] ?? '') as unknown);
    expect(blocks).toHaveLength(2);
    const [action, manifest] = blocks;
    expect(validate('status.schema.json', { protocolVersion: 0, primitives: [], actions: [action] })).toEqual([]);
    expect(validate('manifest.schema.json', manifest)).toEqual([]);
  });

  it('rejects a page target with a second key next to page', () => {
    const actions = [{ label: 'Open', target: { page: 'detail', url: 'https://example.com' } }];
    expect(validate('status.schema.json', { protocolVersion: 0, primitives: [], actions })).toEqual([
      { path: '/actions/0/target/url', message: 'is not allowed' },
    ]);
  });
});

// Protocol version 1 (ADR-0055): the version 0 files, with each file in
// schemas/v1/ taking the place of the version 0 file of the same name, and the
// version 0 describe and list kept under aliases that the version 1 files `$ref`.
const V0_DESCRIBE_ALIAS = 'v0/describe.schema.json';
const V0_LIST_ALIAS = 'v0/list.schema.json';
const v1SchemaDir = new URL('schemas/v1/', protocolDir);
const v1Schemas: Schemas = {
  ...schemas,
  ...loadSchemas(fileURLToPath(v1SchemaDir)),
  [V0_DESCRIBE_ALIAS]: schemas['describe.schema.json'],
  [V0_LIST_ALIAS]: schemas['list.schema.json'],
};
const validateV1 = createValidator(v1Schemas);
const v1SchemaNames = readdirSync(v1SchemaDir)
  .filter((file) => file.endsWith(SCHEMA_SUFFIX))
  .map((file) => file.slice(0, -SCHEMA_SUFFIX.length))
  .sort();

// A `targets.*.json` fixture holds a describe, a place and actions for
// actionTargetErrors, not the output of one schema, so the schema loops skip it.
const isTargetsFixture = (file: string): boolean => file.startsWith('targets.');

function v1FixtureFiles(kind: 'valid' | 'invalid'): string[] {
  return readdirSync(new URL(`fixtures/v1/${kind}/`, protocolDir))
    .filter((file) => !isTargetsFixture(file))
    .sort();
}

function targetsFixtureFiles(kind: 'valid' | 'invalid'): string[] {
  return readdirSync(new URL(`fixtures/v1/${kind}/`, protocolDir)).filter(isTargetsFixture).sort();
}

function readV1Fixture(kind: 'valid' | 'invalid', file: string): unknown {
  return JSON.parse(readFileSync(new URL(`fixtures/v1/${kind}/${file}`, protocolDir), 'utf8'));
}

// Each cross-describe message starts with its JSON Pointer and a colon.
const pointerOf = (message: string): string => message.slice(0, message.indexOf(':'));

/**
 * The paths a version 1 fixture fails at. describeErrors assumes a describe
 * that passed its schema, so only such a describe goes through it.
 */
function v1ErrorPaths(file: string, value: unknown): string[] {
  const paths = validateV1(`${schemaOf(file)}${SCHEMA_SUFFIX}`, value).map((error) => error.path);
  if (paths.length > 0 || schemaOf(file) !== 'describe') return paths;
  return describeErrors(value as DescribeForChecks).map(pointerOf);
}

const expectedV1ErrorPaths: Record<string, string[]> = {
  'answer.extra-key.json': ['/state'],
  'cancel.bad-state.json': ['/state'],
  'decision.no-options.json': ['/options'],
  'describe.action-no-id.json': ['/actions/0/id'],
  'describe.action-no-label.json': ['/actions/0/label'],
  'describe.action-no-scope.json': ['/actions/0/scope'],
  'describe.duplicate-action-id.json': ['/actions/1/id'],
  // A select input takes `default`, but no other key outside the field's list.
  'describe.input-extra-key.json': ['/actions/0/inputs/0/placeholder'],
  'describe.input-secret.json': ['/actions/0/inputs/0/type', '/actions/0/inputs/0'],
  // The page branch checks only the kind, so only the key pattern fails.
  'describe.page-input-bad-key.json': ['/contributions/0/inputs/0'],
  'describe.protocol-version.json': ['/protocolVersion'],
  // The schema takes any string default; only describeErrors checks the options.
  'describe.select-default-not-option.json': ['/actions/0/inputs/0/default'],
  // Only the version 0 field branch that closes its keys sees `default`.
  'describe.text-default.json': ['/actions/0/inputs/0'],
  'events.done-bad-outcome.json': ['/outcome'],
  'events.done-four-next-steps.json': ['/nextSteps'],
  // `nextSteps` is a known field, so only the log branch, which lacks it, fails.
  'events.log-next-steps.json': [''],
  'events.seq-zero.json': ['/seq'],
  // Each field's value is fine; only the mix of two kinds' payloads fails.
  'events.two-kinds.json': [''],
  'list.page-number.json': ['/groups/0/items/0/target/page', '/groups/0/items/0/target'],
  'message.extra-key.json': ['/reply'],
  // A primitive that matches no branch reports only its own path. The
  // collapsed test below checks the list schema fails at `collapsed` itself.
  'page-status.list-group-collapsed-not-boolean.json': ['/primitives/0'],
  'page-status.nine-actions.json': ['/actions'],
  'page-status.page-and-run.json': ['/actions/0/target'],
  'pageInput.bad-key.json': ['/input/Task'],
  'pageInput.long-value.json': ['/input/task'],
  'pageInput.nine-keys.json': ['/input'],
  'pageInput.number-value.json': ['/input/task'],
  'progress.fraction-above-one.json': ['/fraction'],
  'run.bad-job-id.json': ['/jobId'],
  'status.bad-job-id.json': ['/openDecisions/0/jobId'],
  'status.empty-target.json': ['/actions/0/target'],
  'status.input-nested-value.json': ['/actions/0/target/input/env'],
  'status.input-not-object.json': ['/actions/0/target/input'],
  'status.input-only.json': ['/actions/0/target'],
  // The card status keeps the version 0 list, which refuses `target`.
  'status.list-target.json': ['/primitives/0'],
  // A number fits the outer `run` input rule, so only the page branch, which
  // takes strings only, fails.
  'status.input-with-page.json': ['/actions/0/target'],
  'status.page-and-run.json': ['/actions/0/target'],
  'status.page-input-extra-key.json': ['/actions/0/target/extra', '/actions/0/target'],
  'status.run-page-input.json': ['/actions/0/target'],
  'status.target-extra-key.json': ['/actions/0/target/args', '/actions/0/target'],
  'status.target-url.json': ['/actions/0/target/url', '/actions/0/target'],
  'status.three-actions.json': ['/actions'],
  'thread.nested-thread.json': ['/messages/0/body/0'],
};

describe('protocol version 1 schema files', () => {
  it('holds the seven version 1 verbs, the page status, the page target, the list, and the decision, progress and thread primitives', () => {
    expect(v1SchemaNames).toEqual([
      'answer',
      'cancel',
      'decision',
      'describe',
      'events',
      'list',
      'message',
      'page-status',
      'pageInput',
      'progress',
      'run',
      'status',
      'thread',
    ]);
  });

  it('keeps every version 0 file in the version 1 set, adds the three primitives and the version 0 describe and list aliases', () => {
    expect(Object.keys(v1Schemas).sort()).toEqual(
      [
        ...new Set([
          ...Object.keys(schemas),
          ...v1SchemaNames.map((name) => `${name}${SCHEMA_SUFFIX}`),
          V0_DESCRIBE_ALIAS,
          V0_LIST_ALIAS,
        ]),
      ].sort(),
    );
    expect(v1Schemas['badge.schema.json']).toBe(schemas['badge.schema.json']);
    expect(v1Schemas['describe.schema.json']).not.toBe(schemas['describe.schema.json']);
    expect(v1Schemas[V0_DESCRIBE_ALIAS]).toBe(schemas['describe.schema.json']);
    expect(v1Schemas['list.schema.json']).not.toBe(schemas['list.schema.json']);
    expect(v1Schemas[V0_LIST_ALIAS]).toBe(schemas['list.schema.json']);
  });

  it('builds the same version 1 set as loadProtocolSchemas', () => {
    expect(loadProtocolSchemas(fileURLToPath(protocolDir)).schemaSets[1]).toEqual(v1Schemas);
  });

  for (const alias of [V0_DESCRIBE_ALIAS, V0_LIST_ALIAS]) {
    it(`refuses to build the version 1 set without the ${alias} alias`, () => {
      const withoutAlias: Record<string, unknown> = { ...v1Schemas };
      delete withoutAlias[alias];
      expect(() => createValidator(withoutAlias)).toThrow(`names no loaded schema: ${alias}`);
    });
  }
});

describe('protocol version 1 fixtures', () => {
  for (const file of v1FixtureFiles('valid')) {
    it(`v1/valid/${file} passes ${schemaOf(file)}${SCHEMA_SUFFIX}`, () => {
      expect(v1ErrorPaths(file, readV1Fixture('valid', file))).toEqual([]);
    });
  }

  for (const file of v1FixtureFiles('invalid')) {
    it(`v1/invalid/${file} fails ${schemaOf(file)}${SCHEMA_SUFFIX} at the expected paths`, () => {
      const paths = v1ErrorPaths(file, readV1Fixture('invalid', file));
      expect(paths).not.toEqual([]);
      expect(paths).toEqual(expectedV1ErrorPaths[file]);
    });
  }

  it('passes the select default fixture through its schema, so only describeErrors catches it', () => {
    const value = readV1Fixture('invalid', 'describe.select-default-not-option.json');
    expect(validateV1('describe.schema.json', value)).toEqual([]);
    expect(describeErrors(value as DescribeForChecks)).toEqual([
      '/actions/0/inputs/0/default: "profile" is not one of ["debug","release"]',
    ]);
  });

  it('finds no select default problem in any valid version 1 describe fixture', () => {
    const files = v1FixtureFiles('valid').filter((file) => schemaOf(file) === 'describe');
    expect(files).toEqual(expect.arrayContaining(['describe.actions.json', 'describe.select-default.json']));
    for (const file of files) {
      expect(describeErrors(readV1Fixture('valid', file) as DescribeForChecks), file).toEqual([]);
    }
  });

  it('lists expected error paths for exactly the invalid fixtures on disk', () => {
    expect(Object.keys(expectedV1ErrorPaths).sort()).toEqual(v1FixtureFiles('invalid'));
  });

  it('gives every version 1 schema a valid and an invalid fixture, and every fixture a version 1 schema', () => {
    expect(coverageProblems(v1SchemaNames, v1FixtureFiles('valid'), v1FixtureFiles('invalid'))).toEqual([]);
  });

  it('holds the fixtures ADR-0055 clause 4 names: an action missing each required key, a nested thread and a url target', () => {
    for (const [file, key] of [
      ['describe.action-no-id.json', 'id'],
      ['describe.action-no-label.json', 'label'],
      ['describe.action-no-scope.json', 'scope'],
    ] as const) {
      const { actions } = readV1Fixture('invalid', file) as { actions: Record<string, unknown>[] };
      expect(actions).toHaveLength(1);
      expect(Object.keys(actions[0] ?? {})).not.toContain(key);
    }
    expect(readV1Fixture('invalid', 'thread.nested-thread.json')).toMatchObject({
      messages: [{ body: [{ type: 'thread' }] }],
    });
    expect(readV1Fixture('invalid', 'status.target-url.json')).toMatchObject({
      actions: [{ target: { url: 'https://example.com' } }],
    });
  });

  it('holds the fixtures ADR-0072 clause 2 names: a labelled group with collapsed true, and a string value', () => {
    const groupOf = (kind: 'valid' | 'invalid', file: string) =>
      (readV1Fixture(kind, file) as { primitives: { groups: Record<string, unknown>[] }[] }).primitives[0]?.groups[1];
    expect(groupOf('valid', 'page-status.list-group-collapsed.json')).toMatchObject({ title: 'Done', collapsed: true });
    const invalid = readV1Fixture('invalid', 'page-status.list-group-collapsed-not-boolean.json') as {
      primitives: unknown[];
    };
    expect(groupOf('invalid', 'page-status.list-group-collapsed-not-boolean.json')).toMatchObject({
      title: 'Done',
      collapsed: 'true',
    });
    expect(validateV1('list.schema.json', invalid.primitives[0]).map((error) => error.path)).toEqual([
      '/groups/1/collapsed',
    ]);
  });

  it('accepts a list group with collapsed false or with no title, since absent means false and an untitled group ignores it', () => {
    const list = (group: Record<string, unknown>) => ({
      type: 'list',
      groups: [{ items: [{ title: 'One' }], ...group }],
    });
    expect(validateV1('list.schema.json', list({ title: 'Done', collapsed: false }))).toEqual([]);
    expect(validateV1('list.schema.json', list({ collapsed: true }))).toEqual([]);
  });

  it('keeps collapsed out of the version 0 list', () => {
    const value = { type: 'list', groups: [{ title: 'Done', collapsed: true, items: [{ title: 'One' }] }] };
    expect(validate('list.schema.json', value)).not.toEqual([]);
  });

  it('holds the fixtures ADR-0061 clause 2 names, one item over or at each limit', () => {
    const count = (kind: 'valid' | 'invalid', file: string, key: string) =>
      ((readV1Fixture(kind, file) as Record<string, unknown[]>)[key] ?? []).length;
    expect(count('valid', 'page-status.eight-actions.json', 'actions')).toBe(8);
    expect(count('invalid', 'page-status.nine-actions.json', 'actions')).toBe(9);
    expect(count('invalid', 'status.three-actions.json', 'actions')).toBe(3);
    expect(count('valid', 'events.done-next-steps.json', 'nextSteps')).toBe(3);
    expect(count('invalid', 'events.done-four-next-steps.json', 'nextSteps')).toBe(4);
  });
});

// ADR-0061 clauses 4 and 5: each targets fixture holds a schema-valid describe
// and actions, and only actionTargetErrors can tell whether its targets are backed.
type TargetsFixture = { describe: DescribeForChecks; place: ActionPlace; actions: ActionWithTarget[] };

const expectedTargetPointers: Record<string, string[]> = {
  'targets.page-input-undeclared-key.json': ['/0/target'],
  'targets.page-input-wrong-place.json': ['/1/target'],
  'targets.preset-select-outside-options.json': ['/0/target'],
  'targets.preset-undeclared-field.json': ['/0/target'],
  'targets.preset-wrong-type.json': ['/0/target'],
  'targets.repo-action-on-nav-page.json': ['/1/target'],
};

describe('targets fixtures', () => {
  const readTargets = (kind: 'valid' | 'invalid', file: string) => readV1Fixture(kind, file) as TargetsFixture;

  it('finds the valid and invalid targets fixtures', () => {
    expect(targetsFixtureFiles('valid')).toEqual(['targets.page-input.json', 'targets.preset-partial.json']);
    expect(targetsFixtureFiles('invalid')).toEqual(Object.keys(expectedTargetPointers).sort());
  });

  for (const kind of ['valid', 'invalid'] as const) {
    for (const file of targetsFixtureFiles(kind)) {
      it(`${kind}/${file} holds a schema-valid describe, a place and schema-valid actions`, () => {
        const fixture = readTargets(kind, file);
        expect(Object.keys(fixture).sort()).toEqual(['actions', 'describe', 'place']);
        expect(validateV1('describe.schema.json', fixture.describe)).toEqual([]);
        expect(describeErrors(fixture.describe)).toEqual([]);
        expect(['repo', 'none']).toContain(fixture.place);
        expect(validateV1('page-status.schema.json', { protocolVersion: 1, primitives: [], actions: fixture.actions })).toEqual([]);
      });
    }
  }

  for (const file of targetsFixtureFiles('valid')) {
    it(`v1/valid/${file} has every target backed`, () => {
      const { describe: plugin, actions, place } = readTargets('valid', file);
      expect(actionTargetErrors(plugin, actions, place)).toEqual([]);
    });
  }

  for (const file of targetsFixtureFiles('invalid')) {
    it(`v1/invalid/${file} has an unbacked target at the expected pointers`, () => {
      const { describe: plugin, actions, place } = readTargets('invalid', file);
      const errors = actionTargetErrors(plugin, actions, place);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.map(pointerOf)).toEqual(expectedTargetPointers[file]);
    });
  }

  it('holds a valid fixture whose preset inputs each give only some of the declared fields', () => {
    const { describe: plugin, actions } = readTargets('valid', 'targets.preset-partial.json');
    const declared = plugin.actions?.[0]?.inputs?.map((field) => field.id) ?? [];
    const presets = actions.flatMap((action) => ('input' in action.target && action.target.input ? [action.target.input] : []));
    expect(presets.length).toBeGreaterThan(0);
    for (const input of presets) {
      expect(Object.keys(input).length).toBeLessThan(declared.length);
      expect(declared).toEqual(expect.arrayContaining(Object.keys(input)));
    }
  });

  it('names the problem in each invalid fixture', () => {
    const messages = (file: string) => {
      const { describe: plugin, actions, place } = readTargets('invalid', file);
      return actionTargetErrors(plugin, actions, place);
    };
    expect(messages('targets.preset-undeclared-field.json')).toEqual(['/0/target: input "jobs" is not a field of action "build"']);
    expect(messages('targets.preset-wrong-type.json')).toEqual([
      '/0/target: input "jobs" must be a number for a number field, got string',
    ]);
    expect(messages('targets.preset-select-outside-options.json')).toEqual([
      '/0/target: input "target" must be one of ["debug","release"]',
    ]);
    expect(messages('targets.repo-action-on-nav-page.json')).toEqual([
      '/1/target: run "build" has scope "repo", but this place needs "none"',
    ]);
    expect(messages('targets.page-input-undeclared-key.json')).toEqual(['/0/target: input "env" is not an input of page "task"']);
    expect(messages('targets.page-input-wrong-place.json')).toEqual([
      '/1/target: input for page "task" needs a nav.page here, but page "task" is a repo.page',
    ]);
  });

  it('holds a valid fixture whose page targets give some, all and none of the declared inputs', () => {
    const { describe: plugin, actions } = readTargets('valid', 'targets.page-input.json');
    const declared = plugin.contributions.find((contribution) => contribution.id === 'task')?.inputs ?? [];
    const given = actions.flatMap((action) =>
      'page' in action.target && action.target.page === 'task' && action.target.input ? [Object.keys(action.target.input).length] : [],
    );
    expect(given).toEqual(expect.arrayContaining([0, declared.length]));
    expect(given.some((count) => count > 0 && count < declared.length)).toBe(true);
  });
});

// ADR-0066 clause 6: a status, page status or done event that passes its
// schema is still an error when a page target gives a key its page doesn't
// declare. One message is enough for the app to drop the whole output.
describe('page targets with input in whole outputs', () => {
  const declaring = (inputs: string[]): DescribeForChecks => {
    const base = readV1Fixture('valid', 'describe.page-inputs.json') as DescribeForChecks;
    return {
      ...base,
      contributions: base.contributions.map((contribution) => (contribution.id === 'task' ? { ...contribution, inputs } : contribution)),
    };
  };
  const outputs = [
    { file: 'status.page-input.json', key: 'actions' },
    { file: 'page-status.page-input.json', key: 'actions' },
    { file: 'events.done-page-input.json', key: 'nextSteps' },
  ] as const;

  for (const { file, key } of outputs) {
    it(`v1/valid/${file} passes against a describe that declares its keys and fails against one that does not`, () => {
      const output = readV1Fixture('valid', file) as Record<string, ActionWithTarget[]>;
      expect(validateV1(`${schemaOf(file)}${SCHEMA_SUFFIX}`, output)).toEqual([]);
      const actions = output[key] ?? [];
      expect(actionTargetErrors(declaring(['task']), actions, 'repo')).toEqual([]);
      expect(actionTargetErrors(declaring(['tab']), actions, 'repo')).toEqual(['/0/target: input "task" is not an input of page "task"']);
      expect(actionTargetErrors(declaring([]), actions, 'repo')).toEqual(['/0/target: input "task" is not an input of page "task"']);
    });
  }
});

// ADR-0057 clause 13: the app runs no setup check, so a plugin reports what
// needs setting up in its own status output.
describe('a version 1 status that reports a setup need', () => {
  const { supported, schemaSets } = loadProtocolSchemas(fileURLToPath(protocolDir));
  const validateProtocol = createProtocolValidator(supported, schemaSets);
  const fixture = readV1Fixture('valid', 'status.setup-needed.json');

  it('shows a warning badge and a list item that names the fix', () => {
    expect(fixture).toMatchObject({
      primitives: [
        { type: 'badge', tone: 'warning' },
        { type: 'list', groups: [{ items: [{ title: 'Run gh auth login' }] }] },
      ],
    });
  });

  it('passes the version 1 status schema', () => {
    expect(validateProtocol('status.schema.json', fixture, 1)).toEqual({ ok: true });
  });
});

// ADR-0055 clause 2: version 0 refuses a run target and every job verb's output.
describe('version 0 refuses version 1 job output', () => {
  const jobFixtures: [string, string, string][] = [
    ['status.job-run.json', 'run.started.json', 'run'],
    ['status.job-events.json', 'events.log.json', 'events'],
    ['status.job-cancel.json', 'cancel.cancelling.json', 'cancel'],
    ['status.job-answer.json', 'answer.taken.json', 'answer'],
    ['status.job-message.json', 'message.taken.json', 'message'],
  ];

  for (const [v0File, v1File, verb] of jobFixtures) {
    it(`holds valid ${verb} output in invalid/${v0File}, which fails the version 0 status schema`, () => {
      const output = readFixture('invalid', v0File);
      expect(output).toEqual(readV1Fixture('valid', v1File));
      expect(validateV1(`${verb}${SCHEMA_SUFFIX}`, output)).toEqual([]);
      expect(validate('status.schema.json', output)).not.toEqual([]);
    });
  }

  it('holds a version 0 status with a run target, which fails the version 0 status schema only for that target', () => {
    const output = readFixture('invalid', 'status.run-target.json');
    expect(output).toEqual({ protocolVersion: 0, primitives: [], actions: [{ label: 'Build', target: { run: 'x' } }] });
    expect(validate('status.schema.json', output).map((error) => error.path)).toEqual([
      '/actions/0/target/page',
      '/actions/0/target/run',
    ]);
    expect(validateV1('status.schema.json', { ...(output as object), protocolVersion: 1 })).toEqual([]);
  });
});

describe('protocol version 1 schema rules', () => {
  const describeBase = { ...(readFixture('valid', 'describe.minimal.json') as Record<string, unknown>), protocolVersion: 1 };
  const action = { id: 'build', label: 'Build', scope: 'repo' };
  const withActions = (...actions: unknown[]) => ({ ...describeBase, actions });
  const statusBase = { protocolVersion: 1, primitives: [] };
  const decision = readV1Fixture('valid', 'decision.full.json') as Record<string, unknown>;
  const message = { id: 'm1', from: 'plugin', time: '2026-12-06T10:00:00Z', body: [] };
  const thread = (...messages: unknown[]) => ({ type: 'thread', id: 'job-1', acceptsText: false, messages });
  const idPattern = 'must match ^[a-z0-9][a-z0-9-]*$';
  const oneOfNone = (path: string) => ({ path, message: 'must match exactly one oneOf schema, matched 0' });

  // Each rule the version 1 describe shares with version 0 is a $ref into the
  // version 0 file, so no copy can drift from it.
  it('takes every version 0 describe field, the action id and action inputs from the version 0 file by $ref', () => {
    type Schema = { properties: Record<string, unknown>; required: string[] };
    const v0 = schemas['describe.schema.json'] as Schema;
    const v1 = v1Schemas['describe.schema.json'] as Schema;
    const shared = Object.keys(v0.properties).filter((key) => key !== 'protocolVersion' && key !== 'contributions');
    expect(shared).toEqual(['id', 'name', 'version', 'settingsFields', 'capabilities']);
    for (const key of shared) {
      expect(v1.properties[key], key).toEqual({ $ref: `${V0_DESCRIBE_ALIAS}#/properties/${key}` });
    }
    // Contributions gain page `inputs`, so each version 0 contribution key is a $ref instead.
    type ContributionItem = { properties: Record<string, unknown>; required: string[] };
    const v0Contribution = (v0.properties.contributions as { items: ContributionItem }).items;
    const v1Contribution = (v1.properties.contributions as { items: ContributionItem }).items;
    for (const key of Object.keys(v0Contribution.properties)) {
      expect(v1Contribution.properties[key], key).toEqual({
        $ref: `${V0_DESCRIBE_ALIAS}#/properties/contributions/items/properties/${key}`,
      });
    }
    expect(Object.keys(v1Contribution.properties)).toEqual([...Object.keys(v0Contribution.properties), 'inputs']);
    // The array and item rules are copied, not $ref'd, so check every version 0 keyword is still there.
    const v0Contributions = v0.properties.contributions as Record<string, unknown>;
    const v1Contributions = v1.properties.contributions as Record<string, unknown>;
    for (const key of Object.keys(v0Contributions).filter((name) => name !== 'items')) {
      expect(v1Contributions[key], key).toEqual(v0Contributions[key]);
    }
    for (const key of Object.keys(v0Contribution).filter((name) => name !== 'properties')) {
      expect((v1Contribution as Record<string, unknown>)[key], key).toEqual((v0Contribution as Record<string, unknown>)[key]);
    }
    type InputItem = { properties: Record<string, unknown>; required: string[]; oneOf: unknown[] };
    const actionItem = (v1.properties.actions as { items: { properties: Record<string, { items?: InputItem }> } }).items;
    expect(actionItem.properties.id).toEqual({ $ref: `${V0_DESCRIBE_ALIAS}#/properties/contributions/items/properties/id` });
    const input = actionItem.properties.inputs?.items as InputItem;
    const field = `${V0_DESCRIBE_ALIAS}#/properties/settingsFields/items`;
    const v0Field = (v0.properties.settingsFields as { items: InputItem }).items;
    for (const key of Object.keys(v0Field.properties)) {
      expect(input.properties[key], key).toEqual({ $ref: `${field}/properties/${key}` });
    }
    expect(Object.keys(input.properties)).toEqual([...Object.keys(v0Field.properties), 'default']);
    expect(input.oneOf).toEqual(v0Field.oneOf.map((_, index) => ({ $ref: `${field}/oneOf/${index}` })));
    expect(input.required).toEqual(v0Field.required);
    expect(v1.required).toEqual(v0.required);
  });

  it('accepts every version 0 valid describe fixture once it declares version 1', () => {
    for (const file of fixtureFiles('valid').filter((name) => schemaOf(name) === 'describe')) {
      const value = { ...(readFixture('valid', file) as Record<string, unknown>), protocolVersion: 1 };
      expect(validateV1('describe.schema.json', value)).toEqual([]);
    }
  });

  it('rejects every version 0 invalid describe fixture at the same paths once it declares version 1', () => {
    const files = fixtureFiles('invalid').filter(
      (name) => schemaOf(name) === 'describe' && name !== 'describe.protocol-version.json',
    );
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const value = { ...(readFixture('invalid', file) as Record<string, unknown>), protocolVersion: 1 };
      expect(validateV1('describe.schema.json', value)).toEqual(validate('describe.schema.json', readFixture('invalid', file)));
    }
  });

  it('applies each version 0 contribution rule the same way under version 1', () => {
    const page = { kind: 'repo.page', id: 'page', title: 'Page' };
    const rows: [string, unknown, 'valid' | 'invalid'][] = [
      ['ordinary entries', [page, { kind: 'repo.card', id: 'card', title: 'Card', view: 'card', statusOnRefresh: true }], 'valid'],
      ['an entry with when', [{ ...page, when: { files: ['package.json'] } }], 'valid'],
      ['not an array', { page }, 'invalid'],
      ['an entry that is not an object', ['page'], 'invalid'],
      ['two entries sharing an id', [page, { ...page, kind: 'nav.page' }], 'invalid'],
      ['an entry missing kind', [{ id: 'page', title: 'Page' }], 'invalid'],
      ['an entry missing id', [{ kind: 'repo.page', title: 'Page' }], 'invalid'],
      ['an entry missing title', [{ kind: 'repo.page', id: 'page' }], 'invalid'],
      ['an unknown kind', [{ ...page, kind: 'repo.side' }], 'invalid'],
      ['a bad id', [{ ...page, id: 'Page' }], 'invalid'],
      ['an empty title', [{ ...page, title: '' }], 'invalid'],
      ['a bad view', [{ ...page, view: 'View' }], 'invalid'],
      ['a non-boolean statusOnRefresh', [{ ...page, statusOnRefresh: 'yes' }], 'invalid'],
      ['an empty when.files', [{ ...page, when: { files: [] } }], 'invalid'],
      ['a when file with a slash', [{ ...page, when: { files: ['a/b'] } }], 'invalid'],
      ['an extra when key', [{ ...page, when: { files: ['a'], dirs: ['b'] } }], 'invalid'],
      ['an extra entry key', [{ ...page, extra: 1 }], 'invalid'],
    ];
    const v0Base = readFixture('valid', 'describe.minimal.json') as Record<string, unknown>;
    for (const [name, contributions, expected] of rows) {
      const v0Errors = validate('describe.schema.json', { ...v0Base, contributions });
      expect(v0Errors.length === 0 ? 'valid' : 'invalid', name).toBe(expected);
      expect(validateV1('describe.schema.json', { ...describeBase, contributions }), name).toEqual(v0Errors);
    }
  });

  it('requires protocolVersion 1 in describe and status', () => {
    expect(validateV1('describe.schema.json', { ...describeBase, protocolVersion: 0 })).toEqual([
      { path: '/protocolVersion', message: 'must equal 1' },
    ]);
    expect(validateV1('status.schema.json', { protocolVersion: 0, primitives: [] })).toEqual([
      { path: '/protocolVersion', message: 'must equal 1' },
    ]);
  });

  it('validates a folder manifest against the version 1 describe', () => {
    const manifest = { ...(readFixture('valid', 'manifest.folder.json') as Record<string, unknown>), protocolVersion: 1 };
    expect(validateV1('manifest.schema.json', { ...manifest, actions: [action] })).toEqual([]);
    expect(validateV1('manifest.schema.json', { ...manifest, actions: [{ id: 'build' }] })).toEqual([
      { path: '/actions/0/label', message: 'is required' },
      { path: '/actions/0/scope', message: 'is required' },
    ]);
  });

  it('accepts an action with only its required keys, and each scope', () => {
    expect(validateV1('describe.schema.json', withActions(action, { ...action, id: 'sync', scope: 'none' }))).toEqual([]);
  });

  it('rejects a bad value for each action key', () => {
    const rows: [Record<string, unknown>, { path: string; message: string }][] = [
      [{ id: 'Build' }, { path: '/actions/0/id', message: idPattern }],
      [{ id: 'a'.repeat(65) }, { path: '/actions/0/id', message: 'must have at most 64 characters' }],
      [{ label: '' }, { path: '/actions/0/label', message: 'must have at least 1 characters' }],
      [{ scope: 'global' }, { path: '/actions/0/scope', message: 'must be one of ["repo","none"]' }],
      [{ confirm: true }, { path: '/actions/0/confirm', message: 'expected string, got boolean' }],
      [{ cancellable: 'yes' }, { path: '/actions/0/cancellable', message: 'expected boolean, got string' }],
      [{ acceptsText: 1 }, { path: '/actions/0/acceptsText', message: 'expected boolean, got number' }],
      [{ sample: null }, { path: '/actions/0/sample', message: 'expected boolean, got null' }],
      [{ inputs: {} }, { path: '/actions/0/inputs', message: 'expected array, got object' }],
      [{ command: 'ls' }, { path: '/actions/0/command', message: 'is not allowed' }],
    ];
    for (const [change, error] of rows) {
      expect(validateV1('describe.schema.json', withActions({ ...action, ...change }))).toEqual([error]);
    }
  });

  it('checks action inputs with the settings field rules', () => {
    const inputErrors = (...inputs: unknown[]) => validateV1('describe.schema.json', withActions({ ...action, inputs }));
    for (const type of ['text', 'boolean', 'number']) {
      expect(inputErrors({ id: 'f', label: 'F', type })).toEqual([]);
    }
    expect(inputErrors({ id: 'f', label: 'F', type: 'select', options: ['a'] })).toEqual([]);
    expect(inputErrors({ id: 'f', label: 'F', type: 'select' })).toEqual([oneOfNone('/actions/0/inputs/0')]);
    expect(inputErrors({ id: 'f', label: 'F', type: 'text', options: ['a'] })).toEqual([oneOfNone('/actions/0/inputs/0')]);
    expect(inputErrors({ id: 'f', label: 'F', type: 'text' }, { id: 'f', label: 'G', type: 'text' })).toEqual([
      { path: '/actions/0/inputs/1/id', message: 'must be unique, but item 0 has the same value' },
    ]);
  });

  it('allows a string default on a select input and on no other field', () => {
    const inputErrors = (input: Record<string, unknown>) =>
      validateV1('describe.schema.json', withActions({ ...action, inputs: [{ id: 'f', label: 'F', ...input }] }));
    const select = { type: 'select', options: ['a', 'b'] };
    expect(inputErrors({ ...select, default: 'b' })).toEqual([]);
    expect(inputErrors({ ...select, default: 1 })).toEqual([
      { path: '/actions/0/inputs/0/default', message: 'expected string, got number' },
    ]);
    for (const type of ['text', 'boolean', 'number']) {
      expect(inputErrors({ type, default: 'a' })).toEqual([oneOfNone('/actions/0/inputs/0')]);
    }
    // Only action inputs take a default, so a settings field keeps the version 0 rule.
    const settingsFields = [{ id: 'f', label: 'F', ...select, default: 'a' }];
    expect(validateV1('describe.schema.json', { ...describeBase, settingsFields })).toEqual([
      { path: '/settingsFields/0/default', message: 'is not allowed' },
    ]);
  });

  it('rejects any key on an action input outside the field keys and default, for every field type', () => {
    const inputErrors = (input: Record<string, unknown>) =>
      validateV1('describe.schema.json', withActions({ ...action, inputs: [{ id: 'f', label: 'F', ...input }] }));
    const fields: Record<string, Record<string, unknown>> = {
      text: { type: 'text', description: 'D' },
      boolean: { type: 'boolean' },
      number: { type: 'number' },
      select: { type: 'select', options: ['a', 'b'], default: 'a' },
    };
    for (const [type, field] of Object.entries(fields)) {
      expect(inputErrors(field), type).toEqual([]);
      for (const key of ['placeholder', 'required', 'value', 'command']) {
        const errors = inputErrors({ ...field, [key]: 'x' });
        expect(errors[0], `${type} with ${key}`).toEqual({ path: `/actions/0/inputs/0/${key}`, message: 'is not allowed' });
      }
    }
  });

  it('allows an action id that a contribution also uses', () => {
    const value = { ...withActions(action), contributions: [{ kind: 'repo.page', id: 'build', title: 'Build' }] };
    expect(validateV1('describe.schema.json', value)).toEqual([]);
  });

  it('accepts a page or a run target, and zero to two actions', () => {
    const targets = [{ page: 'detail' }, { run: 'build' }];
    for (const target of targets) {
      expect(validateV1('status.schema.json', { ...statusBase, actions: [{ label: 'Go', target }] })).toEqual([]);
    }
    for (const count of [0, 1, 2]) {
      const actions = Array.from({ length: count }, (_, index) => ({ label: 'Go', target: targets[index % 2] }));
      expect(validateV1('status.schema.json', { ...statusBase, actions })).toEqual([]);
    }
  });

  it('rejects a third action, an empty target, a command target and a bad run id', () => {
    const go = (target: unknown) => ({ label: 'Go', target });
    expect(validateV1('status.schema.json', { ...statusBase, actions: [go({ run: 'a' }), go({ run: 'b' }), go({ run: 'c' })] })).toEqual([
      { path: '/actions', message: 'must have at most 2 items' },
    ]);
    expect(validateV1('status.schema.json', { ...statusBase, actions: [go({})] })).toEqual([oneOfNone('/actions/0/target')]);
    expect(validateV1('status.schema.json', { ...statusBase, actions: [go({ command: 'ls' })] })).toEqual([
      { path: '/actions/0/target/command', message: 'is not allowed' },
      oneOfNone('/actions/0/target'),
    ]);
    for (const run of ['', '-x', 'Build', 'a/b']) {
      expect(validateV1('status.schema.json', { ...statusBase, actions: [go({ run })] })).toEqual([
        { path: '/actions/0/target/run', message: idPattern },
      ]);
    }
  });

  it('takes every page status field from the card status by $ref, with 8 actions in place of 2 and the version 1 list', () => {
    type Schema = { properties: Record<string, unknown>; required: string[]; additionalProperties: unknown };
    type Primitives = { type: string; items: { oneOf: { $ref: string }[] } };
    const card = v1Schemas['status.schema.json'] as Schema;
    const page = v1Schemas['page-status.schema.json'] as Schema;
    expect(Object.keys(page.properties)).toEqual(Object.keys(card.properties));
    for (const key of Object.keys(card.properties).filter((name) => name !== 'actions' && name !== 'primitives')) {
      expect(page.properties[key], key).toEqual({ $ref: `status.schema.json#/properties/${key}` });
    }
    // The same primitive files, except that the card's version 0 list is the version 1 list here.
    const cardPrimitives = card.properties.primitives as Primitives;
    const pagePrimitives = page.properties.primitives as Primitives;
    expect(cardPrimitives.items.oneOf).toContainEqual({ $ref: V0_LIST_ALIAS });
    expect(pagePrimitives).toEqual({
      type: 'array',
      items: {
        oneOf: cardPrimitives.items.oneOf.map((branch) => (branch.$ref === V0_LIST_ALIAS ? { $ref: 'list.schema.json' } : branch)),
      },
    });
    expect(cardPrimitives.type).toBe('array');
    expect(page.properties.actions).toEqual({
      type: 'array',
      maxItems: 8,
      items: { $ref: 'status.schema.json#/properties/actions/items' },
    });
    expect((card.properties.actions as { maxItems: number }).maxItems).toBe(2);
    expect(page.required).toEqual(card.required);
    expect(page.additionalProperties).toBe(false);
  });

  it('accepts zero to eight page actions', () => {
    for (const count of [0, 3, 8]) {
      const actions = Array.from({ length: count }, () => ({ label: 'Go', target: { run: 'build' } }));
      expect(validateV1('page-status.schema.json', { ...statusBase, actions })).toEqual([]);
    }
  });

  it('accepts page status output that the card status accepts, and refuses version 0 and an extra key', () => {
    expect(validateV1('page-status.schema.json', readV1Fixture('valid', 'status.run-target.json'))).toEqual([]);
    expect(validateV1('page-status.schema.json', { protocolVersion: 0, primitives: [] })).toEqual([
      { path: '/protocolVersion', message: 'must equal 1' },
    ]);
    expect(validateV1('page-status.schema.json', { ...statusBase, html: '<b>' })).toEqual([
      { path: '/html', message: 'is not allowed' },
    ]);
    expect(validateV1('page-status.schema.json', { protocolVersion: 1 })).toEqual([
      { path: '/primitives', message: 'is required' },
    ]);
  });

  // The card status, the page status and a done event's next steps share one action shape.
  const actionPlaces: { name: string; schema: string; build: (target: unknown) => unknown; at: string }[] = [
    { name: 'a card status', schema: 'status', build: (target) => ({ ...statusBase, actions: [{ label: 'Go', target }] }), at: '/actions/0' },
    {
      name: 'a page status',
      schema: 'page-status',
      build: (target) => ({ ...statusBase, actions: [{ label: 'Go', target }] }),
      at: '/actions/0',
    },
    {
      name: 'a done event',
      schema: 'events',
      build: (target) => ({ ...(readV1Fixture('valid', 'events.done.json') as object), nextSteps: [{ label: 'Go', target }] }),
      at: '/nextSteps/0',
    },
  ];

  for (const place of actionPlaces) {
    it(`accepts each of the four target shapes in ${place.name}`, () => {
      for (const target of [
        { page: 'detail' },
        { page: 'detail', input: {} },
        { page: 'task', input: { task: 't-1' } },
        { page: 'task', input: Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((key) => [key, 'x'.repeat(200)])) },
        { run: 'build' },
        { run: 'build', input: {} },
        { run: 'build', input: { target: 'release', jobs: 4, ratio: 0.5, clean: false, note: '' } },
      ]) {
        expect(validateV1(`${place.schema}${SCHEMA_SUFFIX}`, place.build(target))).toEqual([]);
      }
    });

    it(`rejects every other target shape and any input value that is not a string, number or boolean in ${place.name}`, () => {
      const errors = (target: unknown) => validateV1(`${place.schema}${SCHEMA_SUFFIX}`, place.build(target));
      const target = `${place.at}/target`;
      expect(errors({ page: 'detail', run: 'build' })).toEqual([oneOfNone(target)]);
      expect(errors({ page: 'detail', run: 'build', input: { task: 't-1' } })).toEqual([oneOfNone(target)]);
      expect(errors({ page: 'detail', input: { task: 't-1' }, extra: 'x' })).toEqual([
        { path: `${target}/extra`, message: 'is not allowed' },
        oneOfNone(target),
      ]);
      expect(errors({ input: {} })).toEqual([oneOfNone(target)]);
      expect(errors({})).toEqual([oneOfNone(target)]);
      // Page input breaks a limit: the run rule on `input` passes, and no branch matches.
      const nineKeys = Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map((key) => [key, 'x']));
      for (const input of [nineKeys, { Task: 't-1' }, { task: 1 }, { task: true }, { task: 'x'.repeat(201) }]) {
        expect(errors({ page: 'task', input }), JSON.stringify(input)).toEqual([oneOfNone(target)]);
      }
      for (const [input, type] of [['task=t-1', 'string'], [['t-1'], 'array'], [null, 'null']] as const) {
        expect(errors({ page: 'task', input })).toEqual([
          { path: `${target}/input`, message: `expected object, got ${type}` },
          oneOfNone(target),
        ]);
      }
      expect(errors({ page: 'Task', input: { task: 't-1' } })).toEqual([{ path: `${target}/page`, message: idPattern }, oneOfNone(target)]);
      expect(errors({ run: 'build', label: 'x' })).toEqual([{ path: `${target}/label`, message: 'is not allowed' }, oneOfNone(target)]);
      for (const [input, type] of [['a=b', 'string'], [['a'], 'array'], [null, 'null']] as const) {
        expect(errors({ run: 'build', input })).toEqual([{ path: `${target}/input`, message: `expected object, got ${type}` }]);
      }
      for (const value of [null, ['a'], { b: 1 }]) {
        expect(errors({ run: 'build', input: { a: value } })).toEqual([oneOfNone(`${target}/input/a`)]);
      }
      expect(errors({ run: 'Build', input: {} })).toEqual([{ path: `${target}/run`, message: idPattern }]);
    });
  }

  it('checks the job id pattern and the decision in each open decision', () => {
    const open = (jobId: unknown, entryDecision: unknown = decision) => ({
      ...statusBase,
      openDecisions: [{ jobId, decision: entryDecision }],
    });
    const jobIdPattern = 'must match ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$';
    for (const jobId of ['a', 'Job_1.2-x', 'a'.repeat(64)]) {
      expect(validateV1('status.schema.json', open(jobId))).toEqual([]);
    }
    for (const jobId of ['', '.x', '-x', 'a/b', '../x', 'a b', 'a'.repeat(65)]) {
      expect(validateV1('status.schema.json', open(jobId))).toEqual([{ path: '/openDecisions/0/jobId', message: jobIdPattern }]);
    }
    expect(validateV1('status.schema.json', open('a', { ...decision, type: 'badge' }))).toEqual([
      { path: '/openDecisions/0/decision/type', message: 'must equal "decision"' },
    ]);
    expect(validateV1('status.schema.json', { ...statusBase, openDecisions: [{ jobId: 'a' }] })).toEqual([
      { path: '/openDecisions/0/decision', message: 'is required' },
    ]);
    expect(validateV1('status.schema.json', { ...statusBase, openDecisions: [{ jobId: 'a', decision, repo: '/x' }] })).toEqual([
      { path: '/openDecisions/0/repo', message: 'is not allowed' },
    ]);
  });

  it('requires each decision field', () => {
    for (const key of ['type', 'id', 'title', 'summary', 'options']) {
      const value = { ...decision };
      delete value[key];
      expect(validateV1('decision.schema.json', value)).toEqual([{ path: `/${key}`, message: 'is required' }]);
    }
  });

  it('rejects a bad value for each decision key', () => {
    const rows: [Record<string, unknown>, { path: string; message: string }[]][] = [
      [{ id: 'Merge Gate' }, [{ path: '/id', message: idPattern }]],
      [{ title: '' }, [{ path: '/title', message: 'must have at least 1 characters' }]],
      [{ summary: ['x'] }, [{ path: '/summary', message: 'expected string, got array' }]],
      [{ options: [{ id: 'merge' }] }, [{ path: '/options/0/label', message: 'is required' }]],
      [{ options: [{ label: 'Merge' }] }, [{ path: '/options/0/id', message: 'is required' }]],
      [
        { options: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }] },
        [{ path: '/options/1/id', message: 'must be unique, but item 0 has the same value' }],
      ],
      [{ options: [{ id: 'a', label: 'A', tone: 'error' }] }, [{ path: '/options/0/tone', message: 'is not allowed' }]],
      [{ discards: 'discard' }, [{ path: '/discards', message: 'expected array, got string' }]],
      [{ requiresNotes: ['Revise'] }, [{ path: '/requiresNotes/0', message: idPattern }]],
      [
        { detail: { type: 'badge', label: 'x' } },
        [
          { path: '/detail/markdown', message: 'is required' },
          { path: '/detail/type', message: 'must equal "document"' },
          { path: '/detail/label', message: 'is not allowed' },
        ],
      ],
      [{ jobName: 1 }, [{ path: '/jobName', message: 'expected string, got number' }]],
      [{ html: '<b>' }, [{ path: '/html', message: 'is not allowed' }]],
    ];
    for (const [change, errors] of rows) {
      expect(validateV1('decision.schema.json', { ...decision, ...change })).toEqual(errors);
    }
  });

  it('accepts a decision with only its required fields', () => {
    const { type, id, title, summary } = decision;
    expect(validateV1('decision.schema.json', { type, id, title, summary, options: [{ id: 'ok', label: 'OK' }] })).toEqual([]);
  });

  it('accepts a progress fraction from 0 to 1 and rejects one outside', () => {
    const progress = (fraction: unknown) => ({ type: 'progress', phase: 'build', fraction });
    for (const fraction of [0, 0.5, 1]) {
      expect(validateV1('progress.schema.json', progress(fraction))).toEqual([]);
    }
    expect(validateV1('progress.schema.json', progress(-0.1))).toEqual([{ path: '/fraction', message: 'must be at least 0' }]);
    expect(validateV1('progress.schema.json', progress(1.01))).toEqual([{ path: '/fraction', message: 'must be at most 1' }]);
    expect(validateV1('progress.schema.json', progress('50%'))).toEqual([
      { path: '/fraction', message: 'expected number, got string' },
    ]);
  });

  it('requires a progress phase and string lines, and allows no other key', () => {
    expect(validateV1('progress.schema.json', { type: 'progress', phase: '' })).toEqual([]);
    expect(validateV1('progress.schema.json', { type: 'progress' })).toEqual([{ path: '/phase', message: 'is required' }]);
    expect(validateV1('progress.schema.json', { type: 'progress', phase: 'x', lines: ['a', 2] })).toEqual([
      { path: '/lines/1', message: 'expected string, got number' },
    ]);
    expect(validateV1('progress.schema.json', { type: 'progress', phase: 'x', percent: 5 })).toEqual([
      { path: '/percent', message: 'is not allowed' },
    ]);
  });

  it('accepts every version 0 primitive, a decision and a progress in a thread message body', () => {
    const primitives = [
      ...fixtureFiles('valid')
        .filter((file) => !['describe', 'manifest', 'status'].includes(schemaOf(file)))
        .map((file) => readFixture('valid', file)),
      readV1Fixture('valid', 'decision.full.json'),
      readV1Fixture('valid', 'progress.fraction.json'),
    ];
    expect(primitives).toHaveLength(9);
    expect(validateV1('thread.schema.json', thread({ ...message, body: primitives }))).toEqual([]);
  });

  it('requires each thread and message field', () => {
    for (const key of ['type', 'id', 'acceptsText', 'messages']) {
      const value: Record<string, unknown> = thread();
      delete value[key];
      expect(validateV1('thread.schema.json', value)).toEqual([{ path: `/${key}`, message: 'is required' }]);
    }
    for (const key of ['id', 'from', 'time', 'body']) {
      const value: Record<string, unknown> = { ...message };
      delete value[key];
      expect(validateV1('thread.schema.json', thread(value))).toEqual([{ path: `/messages/0/${key}`, message: 'is required' }]);
    }
  });

  it('rejects a bad thread or message value', () => {
    expect(validateV1('thread.schema.json', { ...thread(), acceptsText: 'yes' })).toEqual([
      { path: '/acceptsText', message: 'expected boolean, got string' },
    ]);
    expect(validateV1('thread.schema.json', thread({ ...message, from: 'app' }))).toEqual([
      { path: '/messages/0/from', message: 'must be one of ["plugin","user"]' },
    ]);
    expect(validateV1('thread.schema.json', thread({ ...message, html: '<b>' }))).toEqual([
      { path: '/messages/0/html', message: 'is not allowed' },
    ]);
    expect(validateV1('thread.schema.json', thread({ ...message, body: [{ type: 'chart' }] }))).toEqual([
      oneOfNone('/messages/0/body/0'),
    ]);
  });

  it('accepts ISO 8601 date-times with a zone, at the edge of each range', () => {
    for (const time of [
      '2026-12-06T10:00:00Z',
      '2026-12-06T10:00:00.123Z',
      '2026-12-06T10:00:00+05:30',
      '2026-01-01T00:00:00Z',
      '2026-12-31T23:59:59Z',
      '2026-01-31T00:00:00Z',
      '2026-02-28T00:00:00Z',
      '2028-02-29T00:00:00Z',
      '2026-04-30T00:00:00Z',
      '2026-07-31T00:00:00Z',
      '2026-08-31T00:00:00Z',
      '2026-10-31T00:00:00Z',
      '2026-12-06T10:00:00-23:59',
      '2026-12-06T10:00:00+00:00',
    ]) {
      expect(validateV1('thread.schema.json', thread({ ...message, time }))).toEqual([]);
    }
  });

  it('rejects time text that is not an ISO 8601 date-time, or names a date or time that cannot exist', () => {
    for (const time of [
      '2026-12-06',
      '2026-12-06 10:00:00Z',
      '2026-12-06T10:00:00',
      'yesterday',
      '2026-12-06T10:00:00Zjunk',
      '2026-00-06T10:00:00Z',
      '2026-13-06T10:00:00Z',
      '2026-12-00T10:00:00Z',
      '2026-12-32T10:00:00Z',
      '2026-02-30T10:00:00Z',
      '2026-04-31T10:00:00Z',
      '2026-06-31T10:00:00Z',
      '2026-09-31T10:00:00Z',
      '2026-11-31T10:00:00Z',
      '2026-12-06T24:00:00Z',
      '2026-12-06T10:60:00Z',
      '2026-12-06T10:00:60Z',
      '2026-12-06T10:00:00+24:00',
      '2026-12-06T10:00:00+05:60',
    ]) {
      expect(validateV1('thread.schema.json', thread({ ...message, time })).map((error) => error.path)).toEqual([
        '/messages/0/time',
      ]);
    }
  });
});

describe('protocol version 1 job verb rules', () => {
  const JOB_ID_PATTERN = '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$';
  const JOB_ID_REF = { $ref: 'run.schema.json#/properties/jobId' };
  const oneOfNone = { path: '', message: 'must match exactly one oneOf schema, matched 0' };
  const log = readV1Fixture('valid', 'events.log.json') as Record<string, unknown>;
  const done = readV1Fixture('valid', 'events.done.json') as Record<string, unknown>;
  const progress = readV1Fixture('valid', 'events.progress.json') as Record<string, unknown>;
  const messageEvent = readV1Fixture('valid', 'events.message.json') as { message: Record<string, unknown> };
  const events = (value: unknown) => validateV1('events.schema.json', value);
  const without = (value: Record<string, unknown>, key: string) => {
    const copy = { ...value };
    delete copy[key];
    return copy;
  };

  it('defines the job id pattern only in run.schema.json, and every other job id $refs it', () => {
    const schemaDir = fileURLToPath(new URL('schemas/', protocolDir));
    const holders = readdirSync(schemaDir, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith(SCHEMA_SUFFIX))
      .filter((file) => readFileSync(`${schemaDir}${file}`, 'utf8').includes(JSON.stringify(JOB_ID_PATTERN)));
    expect(holders).toEqual(['v1/run.schema.json']);

    type Props = { properties: Record<string, unknown> };
    expect((v1Schemas['events.schema.json'] as Props).properties.jobId).toEqual(JOB_ID_REF);
    const status = v1Schemas['status.schema.json'] as { properties: { openDecisions: { items: Props } } };
    expect(status.properties.openDecisions.items.properties.jobId).toEqual(JOB_ID_REF);
  });

  it('accepts a job id up to 64 characters and rejects one that could leave a folder', () => {
    const run = (jobId: string) => validateV1('run.schema.json', { protocolVersion: 1, jobId });
    for (const jobId of ['a', 'Job_1.2-x', 'a'.repeat(64)]) {
      expect(run(jobId)).toEqual([]);
      expect(events({ ...log, jobId })).toEqual([]);
    }
    for (const jobId of ['', '.x', '-x', 'a/b', '../x', 'a b', 'a\\b', 'a'.repeat(65)]) {
      const error = { path: '/jobId', message: `must match ${JOB_ID_PATTERN}` };
      expect(run(jobId)).toEqual([error]);
      expect(events({ ...log, jobId })).toEqual([error]);
    }
  });

  it('requires both run fields, protocolVersion 1 and no other key', () => {
    expect(validateV1('run.schema.json', { protocolVersion: 1 })).toEqual([{ path: '/jobId', message: 'is required' }]);
    expect(validateV1('run.schema.json', { jobId: 'a' })).toEqual([{ path: '/protocolVersion', message: 'is required' }]);
    expect(validateV1('run.schema.json', { protocolVersion: 0, jobId: 'a' })).toEqual([
      { path: '/protocolVersion', message: 'must equal 1' },
    ]);
    expect(validateV1('run.schema.json', { protocolVersion: 1, jobId: 'a', pid: 4 })).toEqual([
      { path: '/pid', message: 'is not allowed' },
    ]);
  });

  it('accepts each cancel state and requires one', () => {
    for (const state of ['cancelling', 'cancelled']) {
      expect(validateV1('cancel.schema.json', { protocolVersion: 1, state })).toEqual([]);
    }
    expect(validateV1('cancel.schema.json', { protocolVersion: 1 })).toEqual([{ path: '/state', message: 'is required' }]);
    expect(validateV1('cancel.schema.json', { protocolVersion: 0, state: 'cancelled' })).toEqual([
      { path: '/protocolVersion', message: 'must equal 1' },
    ]);
  });

  for (const verb of ['answer', 'message']) {
    it(`accepts only { protocolVersion: 1 } from ${verb}`, () => {
      const check = (value: unknown) => validateV1(`${verb}${SCHEMA_SUFFIX}`, value);
      expect(check({ protocolVersion: 1 })).toEqual([]);
      expect(check({})).toEqual([{ path: '/protocolVersion', message: 'is required' }]);
      expect(check({ protocolVersion: 0 })).toEqual([{ path: '/protocolVersion', message: 'must equal 1' }]);
      expect(check({ protocolVersion: 1, jobId: 'a' })).toEqual([{ path: '/jobId', message: 'is not allowed' }]);
    });
  }

  it('requires seq, time, jobId and kind on every event', () => {
    for (const key of ['seq', 'time', 'jobId', 'kind']) {
      expect(events(without(log, key))).toEqual([{ path: `/${key}`, message: 'is required' }]);
    }
  });

  it('takes seq as an integer of 1 or more and time as an ISO 8601 date-time', () => {
    expect(events({ ...log, seq: 1 })).toEqual([]);
    expect(events({ ...log, seq: 1.5 })).toEqual([{ path: '/seq', message: 'expected integer, got number' }]);
    expect(events({ ...log, seq: -1 })).toEqual([{ path: '/seq', message: 'must be at least 1' }]);
    expect(events({ ...log, seq: '2' })).toEqual([{ path: '/seq', message: 'expected integer, got string' }]);
    for (const time of ['2026-12-06', '2026-12-06T10:00:00', 'yesterday', '2026-02-30T10:00:00Z']) {
      expect(events({ ...log, time }).map((error) => error.path)).toEqual(['/time']);
    }
  });

  it('rejects an unknown kind and a kind whose payload is missing or belongs to another kind', () => {
    expect(events({ ...log, kind: 'error' }).map((error) => error.path)).toEqual(['/kind', '']);
    expect(events({ ...log, kind: 'progress' })).toEqual([oneOfNone]);
    expect(events({ ...progress, kind: 'log' })).toEqual([oneOfNone]);
    expect(events(without(log, 'line'))).toEqual([oneOfNone]);
    expect(events(without(progress, 'phase'))).toEqual([oneOfNone]);
    expect(events(without(done, 'outcome'))).toEqual([oneOfNone]);
    expect(events(without(done, 'summary'))).toEqual([oneOfNone]);
    expect(events({ ...log, html: '<b>' })).toEqual([{ path: '/html', message: 'is not allowed' }, oneOfNone]);
  });

  it('accepts a progress event without a fraction and checks the fraction range', () => {
    expect(events(without(progress, 'fraction'))).toEqual([]);
    for (const fraction of [0, 1]) expect(events({ ...progress, fraction })).toEqual([]);
    expect(events({ ...progress, fraction: 1.5 })).toEqual([{ path: '/fraction', message: 'must be at most 1' }]);
    expect(events({ ...progress, fraction: -0.5 })).toEqual([{ path: '/fraction', message: 'must be at least 0' }]);
  });

  it('rejects a log line that holds a line break', () => {
    expect(events({ ...log, line: '' })).toEqual([]);
    for (const line of ['a\nb', 'a\r', '\r\n']) {
      expect(events({ ...log, line }).map((error) => error.path)).toEqual(['/line']);
    }
  });

  it('checks a decision event against the decision primitive', () => {
    const decision = readV1Fixture('valid', 'decision.full.json') as Record<string, unknown>;
    const event = { ...log, kind: 'decision', decision } as Record<string, unknown>;
    delete event.line;
    expect(events(event)).toEqual([]);
    expect(events({ ...event, decision: { ...decision, options: [] } })).toEqual([
      { path: '/decision/options', message: 'must have at least 1 items' },
    ]);
  });

  it('checks a message event against the thread message, which never holds another thread', () => {
    const nested = { type: 'thread', id: 't', acceptsText: false, messages: [] };
    expect(events({ ...messageEvent, message: { ...messageEvent.message, body: [nested] } })).toEqual([
      { path: '/message/body/0', message: 'must match exactly one oneOf schema, matched 0' },
    ]);
    expect(events({ ...messageEvent, message: without(messageEvent.message, 'from') })).toEqual([
      { path: '/message/from', message: 'is required' },
    ]);
  });

  it('accepts zero to three next steps on a done event, for each outcome', () => {
    const step = { label: 'Go', target: { run: 'build' } };
    for (const count of [0, 1, 3]) {
      for (const outcome of ['done', 'failed', 'cancelled']) {
        expect(events({ ...done, outcome, nextSteps: Array.from({ length: count }, () => step) })).toEqual([]);
      }
    }
    expect(events({ ...done, nextSteps: [{ label: 'Go' }] })).toEqual([{ path: '/nextSteps/0/target', message: 'is required' }]);
    expect(events({ ...done, nextSteps: step })).toEqual([{ path: '/nextSteps', message: 'expected array, got object' }]);
  });

  it('rejects next steps on every kind other than done', () => {
    const decision = readV1Fixture('valid', 'decision.full.json');
    const decisionEvent = { ...without(log, 'line'), kind: 'decision', decision };
    const nextSteps = [{ label: 'Go', target: { run: 'build' } }];
    for (const event of [log, progress, messageEvent, decisionEvent]) {
      expect(events(event)).toEqual([]);
      expect(events({ ...event, nextSteps })).toEqual([oneOfNone]);
    }
  });

  it('accepts each done outcome and requires a string summary', () => {
    for (const outcome of ['done', 'failed', 'cancelled']) expect(events({ ...done, outcome })).toEqual([]);
    expect(events({ ...done, summary: 3 })).toEqual([{ path: '/summary', message: 'expected string, got number' }]);
  });
});

// ADR-0066: a version 1 page target may carry input, and a page entry in
// describe may declare `inputs`.
describe('page target with input', () => {
  type PageInputSchema = {
    $ref: string;
    $defs: {
      pageInput: { type: string; maxProperties: number; propertyNames: unknown; additionalProperties: unknown };
      pageTarget: { type: string; properties: Record<string, unknown>; required: string[]; additionalProperties: unknown };
    };
  };
  const pageInputSchema = v1Schemas['pageInput.schema.json'] as PageInputSchema;
  const ID_REF = { $ref: `${V0_DESCRIBE_ALIAS}#/properties/id` };
  const describeBase = { ...(readFixture('valid', 'describe.minimal.json') as Record<string, unknown>), protocolVersion: 1 };
  const withContributions = (...contributions: unknown[]) => ({ ...describeBase, contributions });
  const page = { kind: 'repo.page', id: 'task', title: 'Task' };

  it('defines pageInput as at most 8 id-pattern keys holding strings of at most 200 characters', () => {
    expect(pageInputSchema.$defs.pageInput).toMatchObject({
      type: 'object',
      maxProperties: 8,
      propertyNames: ID_REF,
      additionalProperties: { type: 'string', maxLength: 200 },
    });
    // The id the key rule names is the protocol id pattern every other id uses.
    expect((schemas['describe.schema.json'] as { properties: { id: unknown } }).properties.id).toEqual({
      type: 'string',
      pattern: '^[a-z0-9][a-z0-9-]*$',
      maxLength: 64,
    });
  });

  it('defines pageTarget as page and optional input, with no other key, and validates one at the file root', () => {
    expect(pageInputSchema.$defs.pageTarget).toEqual({
      description: expect.any(String) as unknown,
      type: 'object',
      properties: { page: ID_REF, input: { $ref: 'pageInput.schema.json#/$defs/pageInput' } },
      required: ['page'],
      additionalProperties: false,
    });
    expect(pageInputSchema.$ref).toBe('pageInput.schema.json#/$defs/pageTarget');
  });

  it('gives the page branch of the action target as a $ref to pageTarget', () => {
    type Target = { oneOf: unknown[] };
    const status = v1Schemas['status.schema.json'] as { properties: { actions: { items: { properties: { target: Target } } } } };
    expect(status.properties.actions.items.properties.target.oneOf[0]).toEqual({ $ref: 'pageInput.schema.json#/$defs/pageTarget' });
  });

  it('keeps the input limits in pageInput.schema.json and in no other schema file', () => {
    const schemaDir = fileURLToPath(new URL('schemas/', protocolDir));
    const files = readdirSync(schemaDir, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith(SCHEMA_SUFFIX));
    for (const literal of ['"maxProperties"', '"propertyNames"', '"maxLength": 200']) {
      const holders = files.filter((file) => readFileSync(`${schemaDir}${file}`, 'utf8').includes(literal));
      expect(holders, literal).toEqual(['v1/pageInput.schema.json']);
    }
  });

  it('holds the valid fixtures: a status, a page status and a done event with a page input, and a describe with inputs', () => {
    const target = { page: 'task', input: { task: 't-1' } };
    expect(readV1Fixture('valid', 'status.page-input.json')).toMatchObject({ actions: [{ target }] });
    expect(readV1Fixture('valid', 'page-status.page-input.json')).toMatchObject({ actions: [{ target }, { target: { page: 'task' } }] });
    expect(readV1Fixture('valid', 'events.done-page-input.json')).toMatchObject({ kind: 'done', nextSteps: [{ target }] });
    expect(readV1Fixture('valid', 'pageInput.task.json')).toEqual(target);
    expect(readV1Fixture('valid', 'describe.page-inputs.json')).toMatchObject({
      contributions: expect.arrayContaining([
        expect.objectContaining({ kind: 'repo.page', inputs: ['task'] }),
        expect.objectContaining({ kind: 'nav.page', inputs: ['task'] }),
      ]) as unknown,
    });
  });

  it('holds one invalid fixture per input limit, one item past each', () => {
    const input = (file: string) => (readV1Fixture('invalid', file) as { input: Record<string, unknown> }).input;
    expect(Object.keys(input('pageInput.nine-keys.json'))).toHaveLength(9);
    expect(Object.keys(input('pageInput.bad-key.json'))).toEqual(['Task']);
    expect(input('pageInput.number-value.json')).toEqual({ task: 1 });
    expect([...(input('pageInput.long-value.json').task as string)]).toHaveLength(201);
    expect(validateV1('pageInput.schema.json', readV1Fixture('invalid', 'pageInput.bad-key.json'))).toEqual([
      { path: '/input/Task', message: 'name must match ^[a-z0-9][a-z0-9-]*$' },
    ]);
  });

  it('holds one invalid fixture per other target shape', () => {
    const targetOf = (file: string) =>
      (readV1Fixture('invalid', file) as { actions: { target: Record<string, unknown> }[] }).actions[0]?.target ?? {};
    const shapes: [string, string[]][] = [
      ['status.page-and-run.json', ['page', 'run']],
      ['page-status.page-and-run.json', ['page', 'run']],
      ['status.page-input-extra-key.json', ['extra', 'input', 'page']],
      ['status.input-only.json', ['input']],
      ['status.empty-target.json', []],
      ['status.run-page-input.json', ['input', 'page', 'run']],
    ];
    for (const [file, keys] of shapes) expect(Object.keys(targetOf(file)).sort(), file).toEqual(keys);
  });

  it('refuses a page target with input in a version 0 status, only for the input', () => {
    const output = readFixture('invalid', 'status.page-input.json');
    expect(output).toEqual({
      protocolVersion: 0,
      primitives: [],
      actions: [{ label: 'Open task', target: { page: 'task', input: { task: 't-1' } } }],
    });
    expect(validate('status.schema.json', output)).toEqual([{ path: '/actions/0/target/input', message: 'is not allowed' }]);
    expect(validateV1('status.schema.json', { ...(output as object), protocolVersion: 1 })).toEqual([]);
  });

  it('accepts inputs on a repo.page or nav.page entry, and a page without them', () => {
    for (const kind of ['repo.page', 'nav.page']) {
      for (const inputs of [[], ['task'], ['task', 'step-2', '0']]) {
        expect(validateV1('describe.schema.json', withContributions({ ...page, kind, inputs }))).toEqual([]);
      }
    }
    expect(validateV1('describe.schema.json', withContributions(page))).toEqual([]);
  });

  it('rejects inputs on any other kind, and an inputs key outside the id pattern', () => {
    for (const kind of ['repo.card', 'settings.section']) {
      expect(validateV1('describe.schema.json', withContributions({ ...page, kind, inputs: ['task'] }))).toEqual([
        { path: '/contributions/0', message: 'must match exactly one oneOf schema, matched 0' },
      ]);
    }
    for (const key of ['Task', '', '-x', 'a/b', 'a'.repeat(65)]) {
      expect(validateV1('describe.schema.json', withContributions({ ...page, inputs: [key] })).map((error) => error.path)).toEqual([
        '/contributions/0/inputs/0',
      ]);
    }
    expect(validateV1('describe.schema.json', withContributions({ ...page, inputs: 'task' }))).toEqual([
      { path: '/contributions/0/inputs', message: 'expected array, got string' },
    ]);
    expect(validateV1('describe.schema.json', withContributions({ ...page, command: 'ls' }))).toEqual([
      { path: '/contributions/0/command', message: 'is not allowed' },
    ]);
    expect(validateV1('describe.schema.json', withContributions({ ...page, inputs: ['task'], command: 'ls' }))).toEqual([
      { path: '/contributions/0/command', message: 'is not allowed' },
    ]);
  });

  it('refuses inputs on a version 0 page entry', () => {
    const v0Describe = readFixture('valid', 'describe.minimal.json') as Record<string, unknown>;
    expect(validate('describe.schema.json', { ...v0Describe, contributions: [{ ...page, inputs: ['task'] }] })).toEqual([
      { path: '/contributions/0/inputs', message: 'is not allowed' },
    ]);
  });

  it('still lists protocol versions 0 and 1 only', () => {
    expect(JSON.parse(readFileSync(new URL('version.json', protocolDir), 'utf8'))).toMatchObject({ supported: [0, 1] });
  });
});

// ADR-0068 clauses 1 and 2: a version 1 list item may carry an action target
// on a page status or in a thread message, never in a card or version 0 list,
// and each target gets the same describe checks as an action target.
describe('list item targets', () => {
  type ListSchema = {
    properties: Record<string, unknown>;
    required: string[];
    additionalProperties: unknown;
    $defs: { item: { properties: Record<string, unknown>; required: string[]; additionalProperties: unknown }; target: Record<string, unknown> };
  };
  type V0ListSchema = {
    properties: { groups: { items: { properties: { items: { items: { properties: Record<string, unknown>; required: string[] } } } } } };
    required: string[];
  };
  const v1List = v1Schemas['list.schema.json'] as ListSchema;
  const v0List = schemas['list.schema.json'] as V0ListSchema;
  const ACTION_TARGET = 'status.schema.json#/properties/actions/items/properties/target';
  const plugin = readV1Fixture('valid', 'describe.list-targets.json') as DescribeForChecks;
  const oneOfNone = (path: string) => ({ path, message: 'must match exactly one oneOf schema, matched 0' });
  const list = (...items: unknown[]): PrimitiveWithTargets => ({ type: 'list', groups: [{ items: items as { title: string; target?: ActionWithTarget['target'] }[] }] });
  const pageStatus = (...items: unknown[]) => ({ protocolVersion: 1, primitives: [list(...items)] });
  const fourShapes = [
    { title: 'Page', target: { page: 'task-list' } },
    { title: 'Page with input', target: { page: 'task', input: { task: 't-1' } } },
    { title: 'Run', target: { run: 'build' } },
    { title: 'Run with input', target: { run: 'build', input: { target: 'release' } } },
  ];

  it('defines the item target as the four action target shapes, by $ref to the run branches and pageTarget', () => {
    const { target } = v1List.$defs;
    expect(v1List.$defs.item.properties.target).toEqual({ $ref: 'list.schema.json#/$defs/target' });
    expect(target.oneOf).toEqual([
      { $ref: 'pageInput.schema.json#/$defs/pageTarget' },
      { $ref: `${ACTION_TARGET}/oneOf/1` },
      { $ref: `${ACTION_TARGET}/oneOf/2` },
    ]);
    expect(target.properties).toEqual({
      page: { $ref: `${ACTION_TARGET}/properties/page` },
      run: { $ref: `${ACTION_TARGET}/properties/run` },
      input: { $ref: `${ACTION_TARGET}/properties/input` },
    });
    expect(target.additionalProperties).toBe(false);
    // The run branches it names are the action target's own.
    const card = v1Schemas['status.schema.json'] as { properties: { actions: { items: { properties: { target: { oneOf: unknown[] } } } } } };
    const branches = card.properties.actions.items.properties.target.oneOf;
    expect(branches).toHaveLength(3);
    expect(branches[0]).toEqual({ $ref: 'pageInput.schema.json#/$defs/pageTarget' });
    expect(branches.slice(1)).toEqual([
      expect.objectContaining({ required: ['run'] }),
      expect.objectContaining({ required: ['run', 'input'] }),
    ]);
  });

  it('takes every version 0 list field from the version 0 file by $ref, and adds only target to the item', () => {
    const v0Item = v0List.properties.groups.items.properties.items.items;
    const itemPointer = `${V0_LIST_ALIAS}#/properties/groups/items/properties/items/items/properties`;
    expect(Object.keys(v1List.$defs.item.properties)).toEqual([...Object.keys(v0Item.properties), 'target']);
    for (const key of Object.keys(v0Item.properties)) {
      expect(v1List.$defs.item.properties[key], key).toEqual({ $ref: `${itemPointer}/${key}` });
    }
    expect(v1List.$defs.item.required).toEqual(v0Item.required);
    expect(v1List.$defs.item.additionalProperties).toBe(false);
    expect(v1List.properties.type).toEqual({ $ref: `${V0_LIST_ALIAS}#/properties/type` });
    expect(v1List.properties.title).toEqual({ $ref: `${V0_LIST_ALIAS}#/properties/title` });
    expect(v1List.required).toEqual(v0List.required);
    expect(v1List.additionalProperties).toBe(false);
  });

  it('accepts every version 0 list fixture and refuses every version 0 invalid list fixture at the same paths', () => {
    for (const file of fixtureFiles('valid').filter((name) => schemaOf(name) === 'list')) {
      expect(validateV1('list.schema.json', readFixture('valid', file)), file).toEqual([]);
    }
    const invalid = fixtureFiles('invalid').filter((name) => schemaOf(name) === 'list');
    expect(invalid.length).toBeGreaterThan(0);
    for (const file of invalid) {
      expect(validateV1('list.schema.json', readFixture('invalid', file)), file).toEqual(validate('list.schema.json', readFixture('invalid', file)));
    }
  });

  const places: { name: string; schema: string; build: (...items: unknown[]) => unknown; at: string }[] = [
    { name: 'a page status', schema: 'page-status', build: pageStatus, at: '/primitives/0/groups/0/items' },
    {
      name: 'a thread message event',
      schema: 'events',
      build: (...items) => {
        const event = readV1Fixture('valid', 'events.message.json') as { message: Record<string, unknown> };
        return { ...event, message: { ...event.message, body: [list(...items)] } };
      },
      at: '/message/body/0/groups/0/items',
    },
    {
      name: 'a thread primitive',
      schema: 'thread',
      build: (...items) => ({
        type: 'thread',
        id: 'job-1',
        acceptsText: false,
        messages: [{ id: 'm1', from: 'plugin', time: '2026-12-06T10:00:00Z', body: [list(...items)] }],
      }),
      at: '/messages/0/body/0/groups/0/items',
    },
  ];

  for (const place of places) {
    it(`accepts each of the four target shapes and an item without target in ${place.name}`, () => {
      expect(validateV1(`${place.schema}${SCHEMA_SUFFIX}`, place.build(...fourShapes, { title: 'Plain' }))).toEqual([]);
      expect(validateV1(`${place.schema}${SCHEMA_SUFFIX}`, place.build({ title: 'Plain', tone: 'success', detail: 'd', meta: 'm' }))).toEqual([]);
    });
  }

  // Inside a page status, the list is one branch of the primitive oneOf, so a
  // bad target shows only as that primitive matching no branch.
  it('rejects a malformed target in a list, at the target and its key', () => {
    const errors = (target: unknown) => validateV1('list.schema.json', list({ title: 'x', target }));
    const at = '/groups/0/items/0/target';
    expect(errors({ page: 3 })).toEqual([{ path: `${at}/page`, message: 'expected string, got number' }, oneOfNone(at)]);
    expect(errors({ page: 'Task' })).toEqual([{ path: `${at}/page`, message: 'must match ^[a-z0-9][a-z0-9-]*$' }, oneOfNone(at)]);
    expect(errors({ run: 'Build' })).toEqual([{ path: `${at}/run`, message: 'must match ^[a-z0-9][a-z0-9-]*$' }]);
    expect(errors({})).toEqual([oneOfNone(at)]);
    expect(errors({ page: 'task', run: 'build' })).toEqual([oneOfNone(at)]);
    expect(errors({ input: { task: 't-1' } })).toEqual([oneOfNone(at)]);
    expect(errors({ page: 'task', input: { task: 1 } })).toEqual([oneOfNone(at)]);
    expect(errors({ run: 'build', input: { a: null } })).toEqual([oneOfNone(`${at}/input/a`)]);
    expect(errors({ url: 'https://example.com' })).toEqual([{ path: `${at}/url`, message: 'is not allowed' }, oneOfNone(at)]);
    // The run branches name no type, so `oneOf` counts a string as matching two of them.
    expect(errors('task')).toEqual([
      { path: at, message: 'expected object, got string' },
      { path: at, message: 'must match exactly one oneOf schema, matched 2' },
    ]);
    expect(validateV1('page-status.schema.json', pageStatus({ title: 'x', target: { page: 3 } }))).toEqual([oneOfNone('/primitives/0')]);
  });

  it('refuses a list item target in a version 1 card status and in a version 0 status, and only for the target', () => {
    const card = readV1Fixture('invalid', 'status.list-target.json') as { primitives: { groups: { items: Record<string, unknown>[] }[] }[] };
    expect(card).toMatchObject({ protocolVersion: 1, primitives: [{ type: 'list', groups: [{ items: [{ target: {} }] }] }] });
    expect(validateV1('status.schema.json', card)).toEqual([oneOfNone('/primitives/0')]);
    expect(validateV1('page-status.schema.json', card)).toEqual([]);
    const withoutTarget = structuredClone(card);
    delete withoutTarget.primitives[0]?.groups[0]?.items[0]?.target;
    expect(validateV1('status.schema.json', withoutTarget)).toEqual([]);

    const v0 = readFixture('invalid', 'status.list-target.json') as { primitives: unknown[] };
    expect(v0).toMatchObject({ protocolVersion: 0, primitives: [{ type: 'list', groups: [{ items: [{ target: { page: 'task-list' } }] }] }] });
    expect(validate('status.schema.json', v0)).toEqual([oneOfNone('/primitives/0')]);
    expect(validate('list.schema.json', v0.primitives[0])).toEqual([{ path: '/groups/0/items/0/target', message: 'is not allowed' }]);
    expect(validateV1('page-status.schema.json', { ...v0, protocolVersion: 1 })).toEqual([]);
  });

  it('holds the invalid fixture with a page target that is a number', () => {
    expect(readV1Fixture('invalid', 'list.page-number.json')).toMatchObject({ groups: [{ items: [{ target: { page: 3 } }] }] });
  });

  const validOutputs = [
    { file: 'page-status.list-targets-repo.json', place: 'repo', primitives: (value: Record<string, unknown>) => value.primitives },
    { file: 'page-status.list-targets-nav.json', place: 'none', primitives: (value: Record<string, unknown>) => value.primitives },
    {
      file: 'events.message-list-targets.json',
      place: 'repo',
      primitives: (value: Record<string, unknown>) => (value.message as { body: unknown }).body,
    },
  ] as const;

  for (const { file, place, primitives } of validOutputs) {
    it(`v1/valid/${file} holds the four target shapes and an item without one, each backed at place ${place}`, () => {
      const output = readV1Fixture('valid', file) as Record<string, unknown>;
      expect(validateV1(`${schemaOf(file)}${SCHEMA_SUFFIX}`, output)).toEqual([]);
      const body = primitives(output) as PrimitiveWithTargets[];
      const items = body.flatMap((primitive) => (primitive.groups ?? []).flatMap((group) => group.items));
      const shapes = items.map((item) => (item.target === undefined ? 'none' : Object.keys(item.target).sort().join('+')));
      expect(shapes.sort()).toEqual(['input+page', 'input+run', 'none', 'page', 'run']);
      expect(listTargetErrors(plugin, body, place)).toEqual([]);
      // The other place backs none of the run targets or page targets with input.
      expect(listTargetErrors(plugin, body, place === 'repo' ? 'none' : 'repo')).toHaveLength(3);
    });
  }

  it('checks the describe fixture the valid outputs are backed by', () => {
    expect(validateV1('describe.schema.json', plugin)).toEqual([]);
    expect(describeErrors(plugin)).toEqual([]);
  });

  // Each row is a target that passes the schema but not the describe checks.
  const unbacked: [string, ActionWithTarget['target'], ActionPlace, string][] = [
    ['a run target naming an undeclared action', { run: 'deploy' }, 'repo', 'run "deploy" names no declared action'],
    ['a run target with the wrong scope', { run: 'sync-all' }, 'repo', 'run "sync-all" has scope "none", but this place needs "repo"'],
    ['a repo action on a no-repo place', { run: 'build' }, 'none', 'run "build" has scope "repo", but this place needs "none"'],
    ['preset input with an undeclared field', { run: 'build', input: { jobs: 4 } }, 'repo', 'input "jobs" is not a field of action "build"'],
    [
      'preset input of the wrong type',
      { run: 'sync-all', input: { 'dry-run': 'yes' } },
      'none',
      'input "dry-run" must be a boolean for a boolean field, got string',
    ],
    ['preset input outside the select options', { run: 'build', input: { target: 'Release' } }, 'repo', 'input "target" must be one of ["debug","release"]'],
    ['a page target naming an undeclared page', { page: 'gone' }, 'repo', 'page "gone" names no repo.page or nav.page contribution'],
    ['page input with an undeclared key', { page: 'task', input: { env: 'prod' } }, 'repo', 'input "env" is not an input of page "task"'],
    ['page input on a page without inputs', { page: 'task-list', input: { task: 't-1' } }, 'repo', 'input "task" is not an input of page "task-list"'],
    [
      'page input for the wrong page kind',
      { page: 'task', input: { task: 't-1' } },
      'none',
      'input for page "task" needs a nav.page here, but page "task" is a repo.page',
    ],
  ];

  for (const [name, target, place, problem] of unbacked) {
    it(`gives an error for the whole output for ${name}, as actionTargetErrors does`, () => {
      expect(validateV1('page-status.schema.json', pageStatus({ title: 'Row', target }))).toEqual([]);
      const primitives = [{ type: 'badge', label: 'x' }, list({ title: 'Fine', target: { page: 'task-list' } }, { title: 'Plain' }, { title: 'Row', target })];
      expect(listTargetErrors(plugin, primitives, place)).toEqual([`/1/groups/0/items/2/target: ${problem}`]);
      expect(actionTargetErrors(plugin, [{ target }], place)).toEqual([`/0/target: ${problem}`]);
    });
  }

  it('reports each unbacked target in every list and group, and skips other primitives and items without target', () => {
    const bad = { title: 'Bad', target: { run: 'deploy' } };
    const primitives = [
      list(bad),
      { type: 'document', markdown: 'x' },
      { type: 'list', groups: [{ items: [{ title: 'Plain' }] }, { items: [{ title: 'Fine', target: { run: 'build' } }, bad] }] },
    ];
    expect(listTargetErrors(plugin, primitives, 'repo').map(pointerOf)).toEqual(['/0/groups/0/items/0/target', '/2/groups/1/items/1/target']);
    expect(listTargetErrors(plugin, [], 'repo')).toEqual([]);
    expect(listTargetErrors(plugin, [{ type: 'badge', label: 'x' }], 'repo')).toEqual([]);
  });
});

describe('job verbs in SPEC.md', () => {
  const spec = readFileSync(new URL('SPEC.md', protocolDir), 'utf8');

  it('gives each job verb its argv form', () => {
    for (const form of [
      'run <action> [--repo <realpath>] [--input <json>]',
      'events --job <id> --after <seq>',
      'cancel --job <id>',
      'answer --job <id> --decision <id> --choice <x> [--notes <text>]',
      'message --thread <id> --text <text>',
    ]) {
      expect(spec).toContain(`<command> ${form}\n`);
    }
  });

  it('never says the app kills a process group, only that it never does', () => {
    const sentences = spec.split(/(?<=[.!?])\s+/).filter((sentence) => /process group/i.test(sentence));
    expect(sentences.length).toBeGreaterThan(0);
    for (const sentence of sentences) expect(sentence).toMatch(/\bnever\b/);
  });
});
