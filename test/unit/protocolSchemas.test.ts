import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createValidator, loadSchemas } from '../../protocol/validate.mjs';

const protocolDir = new URL('../../protocol/', import.meta.url);
const schemas = loadSchemas(fileURLToPath(new URL('schemas/', protocolDir)));
const validate = createValidator(schemas);

const SCHEMA_SUFFIX = '.schema.json';
const schemaNames = Object.keys(schemas).map((file) => file.slice(0, -SCHEMA_SUFFIX.length));

const FIXTURE_NAME = /^([a-z]+)\.([a-z0-9-]+)\.json$/;

function fixtureFiles(kind: 'valid' | 'invalid'): string[] {
  return readdirSync(new URL(`fixtures/${kind}/`, protocolDir)).sort();
}

function readFixture(kind: 'valid' | 'invalid', file: string): unknown {
  return JSON.parse(readFileSync(new URL(`fixtures/${kind}/${file}`, protocolDir), 'utf8'));
}

/** The schema a fixture file belongs to, from the part of its name before the first dot. */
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
  'status.no-primitives.json': ['/primitives'],
  'status.protocol-version.json': ['/protocolVersion'],
  'status.three-actions.json': ['/actions'],
  'status.unknown-primitive.json': ['/primitives/0'],
  'table.cell-object.json': ['/rows/0/1'],
};

describe('protocol schema files', () => {
  it('holds describe, status and manifest, and the seven primitives under primitives/', () => {
    expect(readdirSync(new URL('schemas/', protocolDir)).sort()).toEqual([
      'describe.schema.json',
      'manifest.schema.json',
      'primitives',
      'status.schema.json',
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
