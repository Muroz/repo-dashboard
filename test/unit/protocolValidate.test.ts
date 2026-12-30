import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  actionTargetErrors,
  checkPageInput,
  createProtocolValidator,
  createValidator,
  describeErrors,
  loadProtocolSchemas,
  loadSchemas,
  pageInputLimits,
  type ActionWithTarget,
  type DescribeForChecks,
  type PageInputSchema,
  type Schemas,
} from '../../protocol/validate.mjs';
import {
  declaredProtocolVersion,
  PROTOCOL_SCHEMAS,
  PROTOCOL_SCHEMAS_V1,
  SUPPORTED_PROTOCOL_VERSIONS,
} from '../../src/main/plugins/protocolSchemas';

const root = new URL('../../', import.meta.url);

function errorsFor(schema: unknown, value: unknown, extra: Schemas = {}) {
  const validate = createValidator({ 'test.schema.json': schema, ...extra });
  return validate('test.schema.json', value);
}

const badge = {
  type: 'object',
  properties: { tone: { enum: ['success', 'warning'] } },
  required: ['tone'],
};

// One passing and one failing value per supported keyword.
const keywordRows: { keyword: string; schema: unknown; valid: unknown; invalid: unknown }[] = [
  { keyword: 'type', schema: { type: 'string' }, valid: 'a', invalid: 1 },
  {
    keyword: 'properties',
    schema: { properties: { a: { type: 'string' } } },
    valid: { a: 'x' },
    invalid: { a: 1 },
  },
  { keyword: 'required', schema: { required: ['a'] }, valid: { a: 1 }, invalid: { b: 1 } },
  {
    keyword: 'additionalProperties',
    schema: { properties: { a: {} }, additionalProperties: false },
    valid: { a: 1 },
    invalid: { a: 1, b: 2 },
  },
  {
    keyword: 'additionalProperties as a schema',
    schema: { properties: { a: {} }, additionalProperties: { type: 'string' } },
    valid: { a: 1, b: 'x' },
    invalid: { a: 1, b: 2 },
  },
  { keyword: 'items', schema: { items: { type: 'number' } }, valid: [1, 2], invalid: [1, 'x'] },
  { keyword: 'enum', schema: { enum: ['a', 'b'] }, valid: 'b', invalid: 'c' },
  { keyword: 'const', schema: { const: 0 }, valid: 0, invalid: 1 },
  { keyword: 'pattern', schema: { pattern: '^[a-z]+$' }, valid: 'abc', invalid: 'aBc' },
  { keyword: 'minItems', schema: { minItems: 2 }, valid: [1, 2], invalid: [1] },
  { keyword: 'maxItems', schema: { maxItems: 2 }, valid: [1, 2], invalid: [1, 2, 3] },
  { keyword: 'minLength', schema: { minLength: 2 }, valid: 'ab', invalid: 'a' },
  { keyword: 'maxLength', schema: { maxLength: 2 }, valid: 'ab', invalid: 'abc' },
  { keyword: 'minimum', schema: { minimum: 0 }, valid: 0, invalid: -0.5 },
  { keyword: 'maximum', schema: { maximum: 1 }, valid: 1, invalid: 1.5 },
  {
    keyword: 'oneOf',
    schema: { oneOf: [{ type: 'string' }, { type: 'number' }] },
    valid: 1,
    invalid: true,
  },
  { keyword: '$ref', schema: { $ref: 'badge.schema.json' }, valid: { tone: 'success' }, invalid: { tone: 'pink' } },
  { keyword: 'uniqueBy', schema: { uniqueBy: 'id' }, valid: [{ id: 'a' }, { id: 'b' }], invalid: [{ id: 'a' }, { id: 'a' }] },
  { keyword: 'maxProperties', schema: { maxProperties: 2 }, valid: { a: 1, b: 2 }, invalid: { a: 1, b: 2, c: 3 } },
  { keyword: 'propertyNames', schema: { propertyNames: { pattern: '^[a-z]+$' } }, valid: { ab: 1 }, invalid: { ab: 1, B: 2 } },
  {
    keyword: '$defs',
    schema: { $defs: { s: { type: 'string' } }, $ref: 'test.schema.json#/$defs/s' },
    valid: 'a',
    invalid: 1,
  },
];

describe('maxProperties, propertyNames and $defs', () => {
  it('reports too many properties at the object, and ignores maxProperties on other types', () => {
    expect(errorsFor({ maxProperties: 1 }, { a: 1, b: 2 })).toEqual([{ path: '', message: 'must have at most 1 properties' }]);
    expect(errorsFor({ maxProperties: 0 }, {})).toEqual([]);
    expect(errorsFor({ maxProperties: 0 }, [1, 2])).toEqual([]);
    expect(errorsFor({ maxProperties: 0 }, 'ab')).toEqual([]);
  });

  it('reports each bad property name at its own key, and ignores propertyNames on other types', () => {
    const schema = { properties: { a: { propertyNames: { pattern: '^[a-z]+$', maxLength: 2 } } } };
    expect(errorsFor(schema, { a: { ok: 1, Bad: 2, 'x/y': 3 } })).toEqual([
      { path: '/a/Bad', message: 'name must have at most 2 characters' },
      { path: '/a/Bad', message: 'name must match ^[a-z]+$' },
      { path: '/a/x~1y', message: 'name must have at most 2 characters' },
      { path: '/a/x~1y', message: 'name must match ^[a-z]+$' },
    ]);
    expect(errorsFor(schema, { a: ['Bad'] })).toEqual([]);
  });

  it('follows a $ref inside propertyNames', () => {
    const extra = { 'id.schema.json': { pattern: '^[a-z]+$' } };
    expect(errorsFor({ propertyNames: { $ref: 'id.schema.json' } }, { A: 1 }, extra)).toEqual([
      { path: '/A', message: 'name must match ^[a-z]+$' },
    ]);
  });

  it('checks nothing about the value with $defs alone', () => {
    expect(errorsFor({ $defs: { s: { type: 'string' } } }, 1)).toEqual([]);
  });

  it('throws on a bad maxProperties, propertyNames or $defs', () => {
    for (const [schema, message] of [
      [{ maxProperties: -1 }, '"maxProperties" must be a non-negative integer'],
      [{ maxProperties: 1.5 }, '"maxProperties" must be a non-negative integer'],
      [{ propertyNames: 'x' }, 'n.schema.json#/propertyNames: a schema must be an object'],
      [{ propertyNames: { format: 'uri' } }, 'n.schema.json#/propertyNames: unsupported keyword "format"'],
      [{ $defs: [] }, '"$defs" must be an object'],
      [{ $defs: { 'a/b': { format: 'uri' } } }, 'n.schema.json#/$defs/a~1b: unsupported keyword "format"'],
    ] as const) {
      expect(() => createValidator({ 'n.schema.json': schema }), JSON.stringify(schema)).toThrow(message);
    }
  });
});

describe('createValidator keywords', () => {
  for (const row of keywordRows) {
    it(`${row.keyword} accepts a matching value`, () => {
      expect(errorsFor(row.schema, row.valid, { 'badge.schema.json': badge })).toEqual([]);
    });

    it(`${row.keyword} rejects a mismatched value`, () => {
      expect(errorsFor(row.schema, row.invalid, { 'badge.schema.json': badge })).not.toEqual([]);
    });
  }

  it('throws on a keyword outside the supported set, naming it', () => {
    expect(() => createValidator({ 'n.schema.json': { exclusiveMinimum: 0 } })).toThrow(
      'n.schema.json#: unsupported keyword "exclusiveMinimum"',
    );
  });

  it('throws on an unsupported keyword nested in properties, items and oneOf', () => {
    const nested = [
      { properties: { a: { format: 'uri' } } },
      { items: { format: 'uri' } },
      { oneOf: [{ format: 'uri' }] },
      { additionalProperties: { format: 'uri' } },
    ];
    for (const schema of nested) {
      expect(() => createValidator({ 'n.schema.json': schema })).toThrow('"format"');
    }
  });

  it('accepts $schema, $id, title and description as metadata', () => {
    const schema = { $schema: 'x', $id: 'y', title: 'T', description: 'D', type: 'null' };
    expect(errorsFor(schema, null)).toEqual([]);
  });
});

describe('createValidator schema checks', () => {
  const bad: { name: string; schema: unknown; message: string }[] = [
    { name: 'a schema that is not an object', schema: [], message: 'must be an object' },
    { name: 'an unknown type', schema: { type: 'date' }, message: '"type" must be one of' },
    { name: 'a type list', schema: { type: ['string'] }, message: '"type" must be one of' },
    { name: 'properties that is not an object', schema: { properties: [] }, message: '"properties"' },
    { name: 'required with a number', schema: { required: [1] }, message: '"required"' },
    { name: 'required that is not an array', schema: { required: 'a' }, message: '"required"' },
    { name: 'additionalProperties: true', schema: { additionalProperties: true }, message: 'must be false or a schema' },
    { name: 'additionalProperties as a string', schema: { additionalProperties: 'x' }, message: 'must be false or a schema' },
    { name: 'additionalProperties as an array', schema: { additionalProperties: [] }, message: 'must be false or a schema' },
    { name: 'items that is not an object', schema: { items: [{}] }, message: 'must be an object' },
    { name: 'enum that is not an array', schema: { enum: 'a' }, message: '"enum"' },
    { name: 'a pattern that is not a string', schema: { pattern: 1 }, message: '"pattern" must be a string' },
    { name: 'a pattern that does not compile', schema: { pattern: '(' }, message: 'bad "pattern"' },
    { name: 'a negative minItems', schema: { minItems: -1 }, message: '"minItems"' },
    { name: 'a fractional maxItems', schema: { maxItems: 1.5 }, message: '"maxItems"' },
    { name: 'a string minLength', schema: { minLength: '1' }, message: '"minLength"' },
    { name: 'a negative maxLength', schema: { maxLength: -1 }, message: '"maxLength"' },
    { name: 'a string minimum', schema: { minimum: '0' }, message: '"minimum" must be a number' },
    { name: 'a null maximum', schema: { maximum: null }, message: '"maximum" must be a number' },
    { name: 'a $ref pointer to a missing key', schema: { $ref: 'n.schema.json#/properties/gone' }, message: 'names no loaded schema' },
    { name: 'a $ref pointer without a leading slash', schema: { $ref: 'n.schema.json#properties' }, message: 'names no loaded schema' },
    { name: 'a $ref pointer to a value that is not an object', schema: { $ref: 'n.schema.json#/$ref' }, message: 'names no loaded schema' },
    { name: 'an empty oneOf', schema: { oneOf: [] }, message: '"oneOf"' },
    { name: 'a oneOf that is not an array', schema: { oneOf: {} }, message: '"oneOf"' },
    { name: 'a $ref to a missing file', schema: { $ref: 'gone.schema.json' }, message: 'gone.schema.json' },
    { name: 'a $ref that is not a string', schema: { $ref: 1 }, message: '"$ref"' },
    { name: 'a uniqueBy that is not a string', schema: { uniqueBy: ['id'] }, message: '"uniqueBy"' },
    { name: 'an empty uniqueBy', schema: { uniqueBy: '' }, message: '"uniqueBy"' },
  ];

  for (const row of bad) {
    it(`throws on ${row.name}`, () => {
      expect(() => createValidator({ 'n.schema.json': row.schema })).toThrow(row.message);
    });
  }

  it('names the place in the schema where a nested problem is', () => {
    expect(() =>
      createValidator({ 'n.schema.json': { properties: { 'a/b': { oneOf: [{ exclusiveMinimum: 1 }] } } } }),
    ).toThrow('n.schema.json#/properties/a~1b/oneOf/0: unsupported keyword "exclusiveMinimum"');
  });

  it('throws on a $ref cycle that never reads into the value', () => {
    expect(() =>
      createValidator({
        'a.schema.json': { $ref: 'b.schema.json' },
        'b.schema.json': { oneOf: [{ $ref: 'a.schema.json' }] },
      }),
    ).toThrow('$ref cycle: a.schema.json -> b.schema.json -> a.schema.json');
  });

  it('throws on a schema that refers to itself directly', () => {
    expect(() => createValidator({ 'a.schema.json': { $ref: 'a.schema.json' } })).toThrow('$ref cycle');
  });

  it('allows recursion through properties and items', () => {
    const tree = {
      type: 'object',
      properties: { children: { items: { $ref: 'tree.schema.json' } } },
      additionalProperties: false,
    };
    const validate = createValidator({ 'tree.schema.json': tree });
    expect(validate('tree.schema.json', { children: [{ children: [] }] })).toEqual([]);
    expect(validate('tree.schema.json', { children: [{ name: 'x' }] })).toEqual([
      { path: '/children/0/name', message: 'is not allowed' },
    ]);
  });

  it('allows the same schema to be reached twice without a cycle', () => {
    const validate = createValidator({
      'a.schema.json': { oneOf: [{ $ref: 'c.schema.json' }, { $ref: 'b.schema.json' }] },
      'b.schema.json': { $ref: 'c.schema.json', type: 'number' },
      'c.schema.json': { type: 'string' },
    });
    expect(validate('a.schema.json', 'x')).toEqual([]);
  });

  it('throws on a $ref cycle through a pointer', () => {
    expect(() =>
      createValidator({
        'a.schema.json': { properties: { x: { oneOf: [{ $ref: 'a.schema.json#/properties/x' }] } } },
      }),
    ).toThrow('$ref cycle: a.schema.json#/properties/x -> a.schema.json#/properties/x');
  });

  it('checks the schema a pointer lands on, even where the walk from its root never goes', () => {
    expect(() =>
      createValidator({
        'a.schema.json': { properties: { x: { type: 'string' } } },
        'b.schema.json': { $ref: 'a.schema.json#/properties' },
      }),
    ).toThrow('a.schema.json#/properties: unsupported keyword "x"');
  });

  it('checks a pointer target that holds another pointer, and stops at one it has already checked', () => {
    const tree = {
      properties: {
        node: { type: 'object', properties: { children: { items: { $ref: 'tree.schema.json#/properties/node' } } } },
      },
    };
    const validate = createValidator({ 'tree.schema.json': tree, 'root.schema.json': { $ref: 'tree.schema.json#/properties/node' } });
    expect(validate('root.schema.json', { children: [{ children: [] }] })).toEqual([]);
    expect(validate('root.schema.json', { children: [{ children: [1] }] })).toEqual([
      { path: '/children/0/children/0', message: 'expected object, got number' },
    ]);
    const pair = createValidator({
      'a.schema.json': { properties: { x: { items: { $ref: 'b.schema.json#/properties/y' } } } },
      'b.schema.json': { properties: { y: { items: { $ref: 'a.schema.json#/properties/x' } } } },
    });
    expect(pair('a.schema.json', { x: [[[]]] })).toEqual([]);
  });

  it('reads ~0 and ~1 in a pointer as ~ and /, and an empty pointer as the whole file', () => {
    const validate = createValidator({
      'a.schema.json': { properties: { 'p/q~r': { type: 'string' } } },
      'b.schema.json': { $ref: 'a.schema.json#/properties/p~1q~0r' },
      'c.schema.json': { $ref: 'a.schema.json#' },
    });
    expect(validate('b.schema.json', 1)).toEqual([{ path: '', message: 'expected string, got number' }]);
    expect(validate('c.schema.json', { 'p/q~r': 1 })).toEqual([{ path: '/p~1q~0r', message: 'expected string, got number' }]);
  });

  it('steps through an array in a pointer by index, and refuses any other array step', () => {
    const a = { oneOf: [{ type: 'string' }, { type: 'object', properties: { n: { type: 'number' } } }] };
    const withRef = (ref: string) => createValidator({ 'a.schema.json': a, 'b.schema.json': { $ref: ref } });
    expect(withRef('a.schema.json#/oneOf/0')('b.schema.json', 'x')).toEqual([]);
    expect(withRef('a.schema.json#/oneOf/0')('b.schema.json', 1)).toEqual([
      { path: '', message: 'expected string, got number' },
    ]);
    expect(withRef('a.schema.json#/oneOf/1/properties/n')('b.schema.json', 'x')).toEqual([
      { path: '', message: 'expected number, got string' },
    ]);
    for (const step of ['2', '-1', '01', '+0', '0x0', '', 'type']) {
      expect(() => withRef(`a.schema.json#/oneOf/${step}`)).toThrow('names no loaded schema');
    }
  });

  it('applies minimum and maximum only to numbers', () => {
    expect(errorsFor({ minimum: 1, maximum: 2 }, '0')).toEqual([]);
    expect(errorsFor({ minimum: 1, maximum: 2 }, 0)).toEqual([{ path: '', message: 'must be at least 1' }]);
    expect(errorsFor({ minimum: 1, maximum: 2 }, 3)).toEqual([{ path: '', message: 'must be at most 2' }]);
  });

  it('throws when validate names a schema it was not given', () => {
    const validate = createValidator({});
    expect(() => validate('missing.schema.json', {})).toThrow('No schema named missing.schema.json');
  });
});

describe('validate results', () => {
  it('points the path at the failing property', () => {
    const status = {
      type: 'object',
      properties: { primitives: { type: 'array', items: { $ref: 'badge.schema.json' } } },
    };
    const validate = createValidator({ 'status.schema.json': status, 'badge.schema.json': badge });
    expect(validate('status.schema.json', { primitives: [{ tone: 'pink' }] })).toEqual([
      { path: '/primitives/0/tone', message: 'must be one of ["success","warning"]' },
    ]);
  });

  it('points a missing required property at its own path', () => {
    expect(errorsFor(badge, {})).toEqual([{ path: '/tone', message: 'is required' }]);
  });

  it('reports every mismatch, not only the first', () => {
    const schema = {
      type: 'object',
      properties: { a: { type: 'string' }, b: { type: 'string' } },
      required: ['c'],
      additionalProperties: false,
    };
    expect(errorsFor(schema, { a: 1, b: 2, d: 3 })).toEqual([
      { path: '/c', message: 'is required' },
      { path: '/a', message: 'expected string, got number' },
      { path: '/b', message: 'expected string, got number' },
      { path: '/d', message: 'is not allowed' },
    ]);
  });

  it('checks only the keys outside properties against an additionalProperties schema, each at its own path', () => {
    const schema = { properties: { a: { type: 'number' } }, additionalProperties: { type: 'string' } };
    expect(errorsFor(schema, { a: 1, b: 'x', c: 2, d: [] })).toEqual([
      { path: '/c', message: 'expected string, got number' },
      { path: '/d', message: 'expected string, got array' },
    ]);
  });

  it('escapes ~ and / in path segments', () => {
    expect(errorsFor({ additionalProperties: false }, { 'a/b~c': 1 })).toEqual([
      { path: '/a~1b~0c', message: 'is not allowed' },
    ]);
  });

  const typeRows: { type: string; valid: unknown; invalid: unknown[] }[] = [
    { type: 'null', valid: null, invalid: [{}, 0, ''] },
    { type: 'boolean', valid: false, invalid: [0, 'true'] },
    { type: 'object', valid: {}, invalid: [[], null] },
    { type: 'array', valid: [], invalid: [{}, null] },
    { type: 'number', valid: 1.5, invalid: ['1', Number.NaN, Infinity] },
    { type: 'integer', valid: 2, invalid: [1.5, '2'] },
    { type: 'string', valid: '', invalid: [null, []] },
  ];

  for (const row of typeRows) {
    it(`type ${row.type} tells it apart from the other JSON types`, () => {
      expect(errorsFor({ type: row.type }, row.valid)).toEqual([]);
      for (const value of row.invalid) {
        expect(errorsFor({ type: row.type }, value)).toHaveLength(1);
      }
    });
  }

  it('names the expected and actual type', () => {
    expect(errorsFor({ type: 'object' }, [])).toEqual([{ path: '', message: 'expected object, got array' }]);
    expect(errorsFor({ type: 'array' }, null)).toEqual([{ path: '', message: 'expected array, got null' }]);
  });

  it('applies string, array and object keywords only to values of that type', () => {
    const schema = {
      minLength: 1,
      pattern: 'x',
      minItems: 1,
      items: { type: 'string' },
      required: ['a'],
      additionalProperties: false,
    };
    expect(errorsFor(schema, 5)).toEqual([]);
  });

  it('counts characters, not UTF-16 units, for string length', () => {
    expect(errorsFor({ maxLength: 1 }, '😀')).toEqual([]);
    expect(errorsFor({ minLength: 2 }, '😀')).toHaveLength(1);
  });

  it('reports oneOf once at its own path when more than one schema matches', () => {
    const schema = { oneOf: [{ type: 'number' }, { type: 'integer' }] };
    expect(errorsFor(schema, 1)).toEqual([
      { path: '', message: 'must match exactly one oneOf schema, matched 2' },
    ]);
    expect(errorsFor(schema, 1.5)).toEqual([]);
  });

  it('applies keywords next to $ref as well as the referenced schema', () => {
    const errors = errorsFor({ $ref: 'badge.schema.json', required: ['label'] }, { tone: 'pink' }, {
      'badge.schema.json': badge,
    });
    expect(errors).toEqual([
      { path: '/label', message: 'is required' },
      { path: '/tone', message: 'must be one of ["success","warning"]' },
    ]);
  });

  it('reports each repeat under uniqueBy at its key, naming the first item with that value', () => {
    const items = [{ id: 'a' }, { id: 'b' }, { id: 'a' }, { id: 'b' }, { id: 'a' }];
    expect(errorsFor({ uniqueBy: 'id' }, items)).toEqual([
      { path: '/2/id', message: 'must be unique, but item 0 has the same value' },
      { path: '/3/id', message: 'must be unique, but item 1 has the same value' },
      { path: '/4/id', message: 'must be unique, but item 0 has the same value' },
    ]);
  });

  it('compares uniqueBy values by JSON value, so 1 and "1" differ', () => {
    expect(errorsFor({ uniqueBy: 'id' }, [{ id: 1 }, { id: '1' }])).toEqual([]);
    expect(errorsFor({ uniqueBy: 'id' }, [{ id: 1 }, { id: 1 }])).toHaveLength(1);
  });

  it('skips uniqueBy items that are not objects or lack the key, and non-array values', () => {
    expect(errorsFor({ uniqueBy: 'id' }, [{}, {}, 'a', 'a', null, null, [1], [1], { id: 'a' }])).toEqual([]);
    expect(errorsFor({ uniqueBy: 'id' }, { id: 'a' })).toEqual([]);
  });

  it('escapes the uniqueBy key in the error path', () => {
    expect(errorsFor({ uniqueBy: 'a/b' }, [{ 'a/b': 1 }, { 'a/b': 1 }])).toEqual([
      { path: '/1/a~1b', message: 'must be unique, but item 0 has the same value' },
    ]);
  });

  const equalityRows: { name: string; expected: unknown; value: unknown; equal: boolean }[] = [
    { name: 'objects in another key order', expected: { a: 1, b: [2] }, value: { b: [2], a: 1 }, equal: true },
    { name: 'nested arrays', expected: [[1], { a: null }], value: [[1], { a: null }], equal: true },
    { name: 'arrays of other lengths', expected: [1, 2], value: [1], equal: false },
    { name: 'arrays with another item', expected: [1, 2], value: [1, 3], equal: false },
    { name: 'an array and an object', expected: [], value: {}, equal: false },
    { name: 'an object and an array', expected: {}, value: [], equal: false },
    { name: 'objects with more keys', expected: { a: 1 }, value: { a: 1, b: 2 }, equal: false },
    { name: 'objects with other keys', expected: { a: 1 }, value: { b: 1 }, equal: false },
    { name: 'objects with another value', expected: { a: 1 }, value: { a: 2 }, equal: false },
    { name: 'an object and null', expected: { a: 1 }, value: null, equal: false },
    { name: 'a number and a string', expected: 0, value: '0', equal: false },
  ];

  for (const row of equalityRows) {
    it(`const and enum compare ${row.name} by value`, () => {
      expect(errorsFor({ const: row.expected }, row.value)).toHaveLength(row.equal ? 0 : 1);
      expect(errorsFor({ enum: ['other', row.expected] }, row.value)).toHaveLength(row.equal ? 0 : 1);
    });
  }
});

describe('loadSchemas', () => {
  let dir = '';

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = '';
  });

  function makeDir() {
    dir = mkdtempSync(join(tmpdir(), 'protocol-validate-'));
    return dir;
  }

  it('reads *.schema.json files in the folder and its primitives/ subfolder', () => {
    const schemas = makeDir();
    mkdirSync(join(schemas, 'primitives'));
    writeFileSync(join(schemas, 'status.schema.json'), JSON.stringify({ $ref: 'badge.schema.json' }));
    writeFileSync(join(schemas, 'primitives', 'badge.schema.json'), JSON.stringify(badge));
    writeFileSync(join(schemas, 'notes.json'), '{}');
    mkdirSync(join(schemas, 'folder.schema.json'));
    mkdirSync(join(schemas, 'other'));
    writeFileSync(join(schemas, 'other', 'deep.schema.json'), '{}');

    const loaded = loadSchemas(schemas);
    expect(loaded).toEqual({ 'status.schema.json': { $ref: 'badge.schema.json' }, 'badge.schema.json': badge });
    expect(createValidator(loaded)('status.schema.json', { tone: 'pink' })).toEqual([
      { path: '/tone', message: 'must be one of ["success","warning"]' },
    ]);
  });

  it('treats a missing primitives/ folder as empty', () => {
    const schemas = makeDir();
    writeFileSync(join(schemas, 'a.schema.json'), '{"type":"string"}');
    expect(loadSchemas(schemas)).toEqual({ 'a.schema.json': { type: 'string' } });
  });

  it('throws when primitives/ is a file, not a folder', () => {
    const schemas = makeDir();
    writeFileSync(join(schemas, 'primitives'), '');
    expect(() => loadSchemas(schemas)).toThrow(/ENOTDIR/);
  });

  it('throws when both folders hold a file of the same name', () => {
    const schemas = makeDir();
    mkdirSync(join(schemas, 'primitives'));
    writeFileSync(join(schemas, 'badge.schema.json'), '{}');
    writeFileSync(join(schemas, 'primitives', 'badge.schema.json'), '{}');
    expect(() => loadSchemas(schemas)).toThrow('Two schema files are named badge.schema.json');
  });

  it('throws naming a file that is not valid JSON', () => {
    const schemas = makeDir();
    writeFileSync(join(schemas, 'broken.schema.json'), '{');
    expect(() => loadSchemas(schemas)).toThrow(/broken\.schema\.json/);
  });
});

describe('createProtocolValidator', () => {
  // Version 0 takes strings and version 1 takes numbers, so a row shows which set ran.
  const sets = { 0: { 'v.schema.json': { type: 'string' } }, 1: { 'v.schema.json': { type: 'number' } } };
  const validate = createProtocolValidator([0, 1], sets);

  it("validates only against the given version's schema set", () => {
    expect(validate('v.schema.json', 'a', 0)).toEqual({ ok: true });
    expect(validate('v.schema.json', 1, 1)).toEqual({ ok: true });
    expect(validate('v.schema.json', 1, 0)).toEqual({
      ok: false,
      error: 'schema mismatch',
      errors: [{ path: '', message: 'expected string, got number' }],
    });
    expect(validate('v.schema.json', 'a', 1)).toEqual({
      ok: false,
      error: 'schema mismatch',
      errors: [{ path: '', message: 'expected number, got string' }],
    });
  });

  // A schema name no set holds would throw if the validator looked it up, so
  // an error result shows it returned before validating.
  it.each([
    ['2', 2],
    ['the string "1"', '1'],
    ['undefined', undefined],
  ])('returns an error result, without validating, for version %s', (_case, version) => {
    // @ts-expect-error The version must be one that version.json lists.
    expect(validate('missing.schema.json', 'a', version)).toEqual({ ok: false, error: 'unsupported protocol version' });
  });

  it('returns an error result, without validating, when called with no version', () => {
    // @ts-expect-error The version is a required argument.
    expect(validate('missing.schema.json', 'a')).toEqual({ ok: false, error: 'unsupported protocol version' });
  });

  it('throws when a supported version has no schema set', () => {
    expect(() => createProtocolValidator([0, 1, 2], sets)).toThrow('No schema set for protocol version 2');
  });

  it('builds no validator for a set whose version is not supported', () => {
    const only0 = createProtocolValidator([0], sets);
    expect(only0('v.schema.json', 1, 1)).toEqual({ ok: false, error: 'unsupported protocol version' });
  });

  it('checks every schema set up front', () => {
    expect(() => createProtocolValidator([0], { 0: { 'n.schema.json': { format: 'x' } } })).toThrow('"format"');
  });
});

describe('loadProtocolSchemas', () => {
  it('loads version 0 from protocol/schemas/ and version 1 from protocol/schemas/v1/ over it, as the app bundles them', () => {
    const loaded = loadProtocolSchemas(fileURLToPath(new URL('protocol/', root)));
    expect(loaded).toEqual({ supported: [0, 1], schemaSets: { 0: PROTOCOL_SCHEMAS, 1: PROTOCOL_SCHEMAS_V1 } });
  });

  it('throws when version.json lists a version it has no set for', () => {
    const dir = mkdtempSync(join(tmpdir(), 'protocol-versions-'));
    try {
      mkdirSync(join(dir, 'schemas'));
      writeFileSync(join(dir, 'version.json'), '{ "supported": [0, 2] }');
      expect(() => loadProtocolSchemas(dir)).toThrow('No schema set for protocol version 2');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('declaredProtocolVersion', () => {
  const unsupported = (shown: string) => ({
    ok: false,
    reason: 'unsupported',
    message: `declares protocol version ${shown}, but this app supports only versions 0 and 1`,
  });
  const missing = { ok: false, reason: 'missing', message: '/protocolVersion must be one of [0,1]' };

  it.each([
    ['version 0', { protocolVersion: 0 }, { ok: true, version: 0 }],
    ['version 1', { protocolVersion: 1 }, { ok: true, version: 1 }],
    ['version 2', { protocolVersion: 2 }, unsupported('2')],
    ['a string', { protocolVersion: '1' }, unsupported('of type string')],
    ['null', { protocolVersion: null }, unsupported('of type null')],
    ['no protocolVersion', {}, missing],
    ['an array', [1], missing],
    ['null output', null, missing],
  ])('reads %s', (_case, output, expected) => {
    expect(declaredProtocolVersion(output)).toEqual(expected);
  });
});

describe('protocol version', () => {
  it('protocol/version.json lists the supported protocol versions, 0 and 1', () => {
    const text = readFileSync(new URL('protocol/version.json', root), 'utf8');
    expect(JSON.parse(text)).toStrictEqual({ supported: [0, 1] });
    expect(SUPPORTED_PROTOCOL_VERSIONS).toEqual([0, 1]);
  });

  it('leaves the app version in package.json apart from the protocol version', () => {
    const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')) as { version: string };
    expect(pkg.version).toBe('0.1.0');
  });
});

const plugin: DescribeForChecks = {
  contributions: [
    { kind: 'repo.card', id: 'flow-badge' },
    { kind: 'repo.page', id: 'flow-detail' },
    { kind: 'nav.page', id: 'flow-jobs' },
    { kind: 'settings.section', id: 'flow-settings' },
  ],
  actions: [
    {
      id: 'build',
      scope: 'repo',
      inputs: [
        { id: 'target', type: 'select', options: ['debug', 'release'] },
        { id: 'jobs', type: 'number' },
        { id: 'note', type: 'text' },
        { id: 'clean', type: 'boolean' },
      ],
    },
    { id: 'lint', scope: 'repo' },
    { id: 'sync-all', scope: 'none' },
  ],
};

const run = (id: string, input?: Record<string, string | number | boolean>): ActionWithTarget => ({
  target: input === undefined ? { run: id } : { run: id, input },
});
const page = (id: string): ActionWithTarget => ({ target: { page: id } });

describe('actionTargetErrors', () => {
  it('returns no message when every target is backed', () => {
    expect(actionTargetErrors(plugin, [], 'repo')).toEqual([]);
    expect(actionTargetErrors(plugin, [run('build'), run('lint'), page('flow-detail'), page('flow-jobs')], 'repo')).toEqual([]);
    expect(actionTargetErrors(plugin, [run('sync-all'), page('flow-jobs'), page('flow-detail')], 'none')).toEqual([]);
  });

  it('flags a run id that the describe does not declare', () => {
    expect(actionTargetErrors(plugin, [run('deploy')], 'repo')).toEqual(['/0/target: run "deploy" names no declared action']);
  });

  it('flags every run target when the describe declares no actions', () => {
    const noActions: DescribeForChecks = { contributions: plugin.contributions };
    expect(actionTargetErrors(noActions, [page('flow-detail'), run('build')], 'repo')).toEqual([
      '/1/target: run "build" names no declared action',
    ]);
  });

  it('flags a no-repo action where a repo is the place', () => {
    expect(actionTargetErrors(plugin, [run('sync-all')], 'repo')).toEqual([
      '/0/target: run "sync-all" has scope "none", but this place needs "repo"',
    ]);
  });

  it('flags a repo action where no repo is the place', () => {
    expect(actionTargetErrors(plugin, [run('build')], 'none')).toEqual([
      '/0/target: run "build" has scope "repo", but this place needs "none"',
    ]);
  });

  it('flags a page id that names no repo.page or nav.page contribution', () => {
    expect(actionTargetErrors(plugin, [page('missing')], 'repo')).toEqual([
      '/0/target: page "missing" names no repo.page or nav.page contribution',
    ]);
    for (const id of ['flow-badge', 'flow-settings']) {
      expect(actionTargetErrors(plugin, [page(id)], 'repo'), id).toEqual([
        `/0/target: page "${id}" names no repo.page or nav.page contribution`,
      ]);
    }
  });

  it('gives one message per unbacked target, each naming that target by index', () => {
    const actions = [page('missing'), run('build'), run('deploy'), page('flow-detail'), run('sync-all')];
    expect(actionTargetErrors(plugin, actions, 'repo').map((message) => message.split(':')[0])).toEqual([
      '/0/target',
      '/2/target',
      '/4/target',
    ]);
  });

  it('accepts a preset input that gives some or all fields, each with a valid value', () => {
    const inputs = [
      {},
      { target: 'release' },
      { jobs: 4, note: '' },
      { target: 'debug', jobs: 0.5, note: 'x', clean: false },
    ];
    for (const input of inputs) {
      expect(actionTargetErrors(plugin, [run('build', input)], 'repo'), JSON.stringify(input)).toEqual([]);
    }
  });

  it('flags a preset input field that the action does not declare', () => {
    expect(actionTargetErrors(plugin, [run('build', { target: 'release', env: 'prod' })], 'repo')).toEqual([
      '/0/target: input "env" is not a field of action "build"',
    ]);
    expect(actionTargetErrors(plugin, [run('lint', { fix: true })], 'repo')).toEqual([
      '/0/target: input "fix" is not a field of action "lint"',
    ]);
  });

  it('flags an inherited property name as an undeclared field', () => {
    for (const text of ['{"__proto__":"x"}', '{"constructor":"x"}', '{"toString":"x"}']) {
      const input = JSON.parse(text) as Record<string, string>;
      expect(actionTargetErrors(plugin, [run('build', input)], 'repo'), text).toHaveLength(1);
    }
  });

  it('flags a preset value whose JSON type differs from its field kind', () => {
    const rows: [Record<string, string | number | boolean>, string][] = [
      [{ target: 1 }, 'input "target" must be a string for a select field, got number'],
      [{ jobs: '4' }, 'input "jobs" must be a number for a number field, got string'],
      [{ note: true }, 'input "note" must be a string for a text field, got boolean'],
      [{ clean: 'yes' }, 'input "clean" must be a boolean for a boolean field, got string'],
    ];
    for (const [input, message] of rows) {
      expect(actionTargetErrors(plugin, [run('build', input)], 'repo')).toEqual([`/0/target: ${message}`]);
    }
  });

  it('flags a select value outside its options', () => {
    expect(actionTargetErrors(plugin, [run('build', { target: 'Release' })], 'repo')).toEqual([
      '/0/target: input "target" must be one of ["debug","release"]',
    ]);
  });

  it('checks the scope before the preset input', () => {
    expect(actionTargetErrors(plugin, [run('build', { target: 'release' })], 'none')).toEqual([
      '/0/target: run "build" has scope "repo", but this place needs "none"',
    ]);
  });
});

describe('checkPageInput', () => {
  const pages: DescribeForChecks = {
    contributions: [
      { kind: 'repo.card', id: 'task-badge', inputs: ['task'] },
      { kind: 'repo.page', id: 'task', inputs: ['task', 'tab'] },
      { kind: 'repo.page', id: 'task-list' },
      { kind: 'nav.page', id: 'all-tasks', inputs: ['task'] },
      { kind: 'settings.section', id: 'task-settings', inputs: ['task'] },
    ],
  };
  const shippedSchema = JSON.parse(
    readFileSync(new URL('protocol/schemas/v1/pageInput.schema.json', root), 'utf8'),
  ) as PageInputSchema;
  const manyKeys = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`k${index}`, 'x']));
  const declaringAll = (keys: string[]): DescribeForChecks => ({ contributions: [{ kind: 'repo.page', id: 'wide', inputs: keys }] });

  it('passes input with some, all or none of the declared keys', () => {
    for (const input of [{}, { task: 't-1' }, { tab: 'log' }, { task: 't-1', tab: 'log' }]) {
      expect(checkPageInput(pages, 'task', input, 'repo'), JSON.stringify(input)).toEqual({ ok: true });
    }
    expect(checkPageInput(pages, 'all-tasks', { task: '' }, 'none')).toEqual({ ok: true });
    expect(checkPageInput(pages, 'task-list', {}, 'repo')).toEqual({ ok: true });
  });

  it('refuses a page id that names no repo.page or nav.page', () => {
    for (const id of ['missing', 'task-badge', 'task-settings']) {
      expect(checkPageInput(pages, id, { task: 't-1' }, 'repo'), id).toEqual({
        ok: false,
        reason: `page "${id}" names no repo.page or nav.page contribution`,
      });
    }
  });

  it('refuses a key the page does not declare', () => {
    expect(checkPageInput(pages, 'task', { task: 't-1', env: 'prod' }, 'repo')).toEqual({
      ok: false,
      reason: 'input "env" is not an input of page "task"',
    });
  });

  it('refuses any key for a page without inputs', () => {
    expect(checkPageInput(pages, 'task-list', { task: 't-1' }, 'repo')).toEqual({
      ok: false,
      reason: 'input "task" is not an input of page "task-list"',
    });
  });

  it('refuses an inherited property name as an undeclared key', () => {
    for (const text of ['{"__proto__":"x"}', '{"constructor":"x"}', '{"toString":"x"}']) {
      const input = JSON.parse(text) as Record<string, string>;
      expect(checkPageInput(pages, 'task', input, 'repo'), text).toMatchObject({ ok: false });
    }
  });

  it('refuses a value that is not a string', () => {
    expect(checkPageInput(pages, 'task', { task: 1 }, 'repo')).toEqual({ ok: false, reason: 'input "task" must be a string, got number' });
  });

  it('refuses a page whose kind does not fit the place', () => {
    expect(checkPageInput(pages, 'all-tasks', { task: 't-1' }, 'repo')).toEqual({
      ok: false,
      reason: 'input for page "all-tasks" needs a repo.page here, but page "all-tasks" is a nav.page',
    });
    expect(checkPageInput(pages, 'task', {}, 'none')).toEqual({
      ok: false,
      reason: 'input for page "task" needs a nav.page here, but page "task" is a repo.page',
    });
  });

  it('holds the shipped limits of the schema file', () => {
    const limits = pageInputLimits(shippedSchema);
    const keys = Object.keys(manyKeys(limits.maxKeys + 1));
    expect(checkPageInput(declaringAll(keys), 'wide', manyKeys(limits.maxKeys), 'repo')).toEqual({ ok: true });
    expect(checkPageInput(declaringAll(keys), 'wide', manyKeys(limits.maxKeys + 1), 'repo')).toEqual({
      ok: false,
      reason: `input for page "wide" has ${limits.maxKeys + 1} keys, but at most ${limits.maxKeys} are allowed`,
    });
    expect(checkPageInput(pages, 'task', { task: 'x'.repeat(limits.maxValueLength) }, 'repo')).toEqual({ ok: true });
    expect(checkPageInput(pages, 'task', { task: 'x'.repeat(limits.maxValueLength + 1) }, 'repo')).toEqual({
      ok: false,
      reason: `input "task" must have at most ${limits.maxValueLength} characters`,
    });
  });

  it('counts characters, not UTF-16 units, as the schema validator does', () => {
    const { maxValueLength } = pageInputLimits(shippedSchema);
    expect(checkPageInput(pages, 'task', { task: '😀'.repeat(maxValueLength) }, 'repo')).toEqual({ ok: true });
  });

  it('follows the limits of a schema with changed limits', () => {
    const lowered = structuredClone(shippedSchema);
    lowered.$defs.pageInput.maxProperties = 2;
    lowered.$defs.pageInput.additionalProperties.maxLength = 5;
    const keys = ['a', 'b', 'c'];
    expect(checkPageInput(declaringAll(keys), 'wide', { a: '12345', b: 'x' }, 'repo', { schema: lowered })).toEqual({ ok: true });
    expect(checkPageInput(declaringAll(keys), 'wide', { a: 'x', b: 'x', c: 'x' }, 'repo', { schema: lowered })).toEqual({
      ok: false,
      reason: 'input for page "wide" has 3 keys, but at most 2 are allowed',
    });
    expect(checkPageInput(declaringAll(keys), 'wide', { a: '123456' }, 'repo', { schema: lowered })).toEqual({
      ok: false,
      reason: 'input "a" must have at most 5 characters',
    });
    // The same input passes at the shipped limits.
    expect(checkPageInput(declaringAll(keys), 'wide', { a: '123456', b: 'x', c: 'x' }, 'repo')).toEqual({ ok: true });
  });

  it('refuses a schema whose limits are missing or not non-negative integers', () => {
    const broken = (change: (schema: PageInputSchema) => void) => {
      const schema = structuredClone(shippedSchema);
      change(schema);
      return schema;
    };
    const schemas = [
      broken((schema) => delete (schema.$defs.pageInput as Partial<PageInputSchema['$defs']['pageInput']>).maxProperties),
      broken((schema) => (schema.$defs.pageInput.additionalProperties.maxLength = -1)),
      broken((schema) => (schema.$defs.pageInput.maxProperties = 1.5)),
      {} as PageInputSchema,
    ];
    for (const schema of schemas) {
      expect(() => checkPageInput(pages, 'task', {}, 'repo', { schema })).toThrow(/pageInput schema gives no (maxKeys|maxValueLength) limit/);
    }
  });
});

describe('actionTargetErrors on page targets with input', () => {
  const pages: DescribeForChecks = {
    contributions: [
      { kind: 'repo.page', id: 'task', inputs: ['task'] },
      { kind: 'nav.page', id: 'all-tasks' },
    ],
  };
  const pageWith = (id: string, input: Record<string, string>): ActionWithTarget => ({ target: { page: id, input } });

  it('passes declared keys and checks each target with input as checkPageInput does', () => {
    expect(actionTargetErrors(pages, [pageWith('task', { task: 't-1' }), pageWith('task', {})], 'repo')).toEqual([]);
    expect(
      actionTargetErrors(pages, [pageWith('task', { env: 'x' }), pageWith('all-tasks', {}), pageWith('gone', {})], 'repo'),
    ).toEqual([
      '/0/target: input "env" is not an input of page "task"',
      '/1/target: input for page "all-tasks" needs a repo.page here, but page "all-tasks" is a nav.page',
      '/2/target: page "gone" names no repo.page or nav.page contribution',
    ]);
  });

  it('leaves a page target without input free to open a page of either kind', () => {
    expect(actionTargetErrors(pages, [page('task'), page('all-tasks')], 'none')).toEqual([]);
  });
});

describe('describeErrors', () => {
  const withInputs = (...inputs: NonNullable<NonNullable<DescribeForChecks['actions']>[number]['inputs']>) => ({
    contributions: [],
    actions: [{ id: 'build', scope: 'repo', inputs }],
  });
  const select = { id: 'target', type: 'select', options: ['debug', 'release'] };

  it('returns no message for a describe with no actions, no inputs or no select default', () => {
    expect(describeErrors({ contributions: [] })).toEqual([]);
    expect(describeErrors({ contributions: [], actions: [{ id: 'lint', scope: 'repo' }] })).toEqual([]);
    expect(describeErrors(withInputs(select, { id: 'note', type: 'text' }))).toEqual([]);
  });

  it('returns no message when the default is one of the options', () => {
    expect(describeErrors(withInputs({ ...select, default: 'release' }))).toEqual([]);
  });

  it('flags each select default that is not one of its options, by pointer', () => {
    const value: DescribeForChecks = {
      contributions: [],
      actions: [
        { id: 'lint', scope: 'repo', inputs: [{ ...select, default: 'debug' }] },
        { id: 'build', scope: 'repo', inputs: [{ id: 'note', type: 'text' }, { ...select, default: 'profile' }] },
        { id: 'sync', scope: 'none', inputs: [{ ...select, default: '' }] },
      ],
    };
    expect(describeErrors(value)).toEqual([
      '/actions/1/inputs/1/default: "profile" is not one of ["debug","release"]',
      '/actions/2/inputs/0/default: "" is not one of ["debug","release"]',
    ]);
  });
});
