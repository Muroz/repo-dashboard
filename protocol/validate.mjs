// The one JSON Schema validator that the app and plugin-check share
// (ADR-0046 clause 4). It imports only Node built-ins (ADR-0046 clause 5), so
// it supports a fixed subset of JSON Schema, plus `uniqueBy`, which JSON
// Schema lacks. To use a new keyword in a schema, add it here first. A `$ref`
// names a loaded file by bare name, optionally followed by `#` and a JSON
// Pointer into that file. It also holds the cross-describe checks, further
// down, which compare an output with the plugin's `describe`.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
// An import, not a file read, so that esbuild bundles the schema into the app's
// main process, where no `protocol/` folder sits beside the bundle.
import pageInputSchema from './schemas/v1/pageInput.schema.json' with { type: 'json' };

const KEYWORDS = new Set([
  'type',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
  'const',
  'pattern',
  'minItems',
  'maxItems',
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'maxProperties',
  'propertyNames',
  'oneOf',
  '$ref',
  // Named schemas that other schemas `$ref` by pointer. They check nothing
  // about the value of the schema that holds them.
  '$defs',
  // Not JSON Schema: `"uniqueBy": "id"` rejects an array in which two object
  // items hold the same `id` value.
  'uniqueBy',
]);

// Annotations that change nothing about what a value must look like.
const METADATA = new Set(['$schema', '$id', 'title', 'description']);

const TYPES = new Set(['null', 'boolean', 'object', 'array', 'number', 'integer', 'string']);

const SCHEMA_SUFFIX = '.schema.json';

/**
 * Reads every `*.schema.json` file in `dir` and in `dir/primitives/`, keyed by
 * file name. A missing `primitives/` folder counts as empty. Throws when both
 * folders hold a file with the same name, or when a file isn't valid JSON.
 */
export function loadSchemas(dir) {
  const schemas = {};
  for (const folder of [dir, join(dir, 'primitives')]) {
    for (const name of schemaFileNames(folder)) {
      if (Object.hasOwn(schemas, name)) {
        throw new Error(`Two schema files are named ${name}`);
      }
      const file = join(folder, name);
      try {
        schemas[name] = JSON.parse(readFileSync(file, 'utf8'));
      } catch (error) {
        throw new Error(`Can't parse ${file}: ${error.message}`);
      }
    }
  }
  return schemas;
}

function schemaFileNames(folder) {
  let entries;
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(SCHEMA_SUFFIX))
    .map((entry) => entry.name)
    .sort();
}

/**
 * Reads `version.json` and the schema set of each version it lists from the
 * protocol folder `protocolDir`. Version 0 is `schemas/` with its primitives.
 * Version 1 is the version 0 set with each file in `schemas/v1/` in place of
 * its namesake, plus the version 0 describe and list as
 * `v0/describe.schema.json` and `v0/list.schema.json` (ADR-0055 clauses 2 and
 * 3). Throws when `version.json` lists a version this function has no set for.
 */
export function loadProtocolSchemas(protocolDir) {
  const { supported } = JSON.parse(readFileSync(join(protocolDir, 'version.json'), 'utf8'));
  const schemasDir = join(protocolDir, 'schemas');
  const v0 = loadSchemas(schemasDir);
  const known = {
    0: v0,
    1: {
      ...v0,
      ...loadSchemas(join(schemasDir, 'v1')),
      'v0/describe.schema.json': v0['describe.schema.json'],
      'v0/list.schema.json': v0['list.schema.json'],
    },
  };
  const schemaSets = {};
  for (const version of supported) {
    if (!Object.hasOwn(known, version)) throw new Error(`No schema set for protocol version ${version}`);
    schemaSets[version] = known[version];
  }
  return { supported, schemaSets };
}

/**
 * Builds one validator per version in `supported`, from `schemaSets[version]`,
 * and throws as `createValidator` does, or when a version has no set. Returns
 * `validate(schemaName, value, version)`, which checks `value` against that
 * version's set only (ADR-0055 clause 6). For a `version` not in `supported`,
 * including a missing one, it returns
 * `{ ok: false, error: 'unsupported protocol version' }` without validating.
 */
export function createProtocolValidator(supported, schemaSets) {
  // A Map compares keys with SameValueZero, so the string '1' never matches 1.
  const validators = new Map();
  for (const version of supported) {
    if (!Object.hasOwn(schemaSets, version)) throw new Error(`No schema set for protocol version ${version}`);
    validators.set(version, createValidator(schemaSets[version]));
  }
  return function validate(schemaName, value, version) {
    const check = validators.get(version);
    if (check === undefined) return { ok: false, error: 'unsupported protocol version' };
    const errors = check(schemaName, value);
    return errors.length === 0 ? { ok: true } : { ok: false, error: 'schema mismatch', errors };
  };
}

/**
 * Checks every schema up front and throws on an unsupported keyword, a bad
 * keyword value, a `$ref` to a file not in `schemas` or a pointer that lands
 * on no object, or a `$ref` cycle. Then
 * returns `validate(schemaName, value)`.
 * `validate` returns every mismatch as `{path, message}`, where `path` is a
 * JSON Pointer into `value`. An empty array means the value is valid.
 */
export function createValidator(schemas) {
  const fragments = new Set();
  for (const [name, schema] of Object.entries(schemas)) {
    checkSchema(schema, name, '', schemas, fragments);
  }
  // A pointer may land on a part of a file that the walk from its root never
  // treats as a schema, such as a `properties` map, so check each target too.
  // The loop also visits fragments that these checks add, each once.
  for (const ref of fragments) {
    const [file, pointer] = splitRef(ref);
    checkSchema(resolveRef(schemas, ref), file, pointer, schemas, fragments);
  }
  checkRefCycles(schemas, fragments);

  return function validate(schemaName, value) {
    if (!Object.hasOwn(schemas, schemaName)) {
      throw new Error(`No schema named ${schemaName}`);
    }
    const errors = [];
    validateSchema(schemas, schemas[schemaName], value, '', errors);
    return errors;
  };
}

function checkSchema(schema, file, at, schemas, fragments) {
  const where = `${file}#${at}`;
  if (!isPlainObject(schema)) {
    throw new Error(`${where}: a schema must be an object`);
  }
  for (const [keyword, arg] of Object.entries(schema)) {
    if (METADATA.has(keyword)) continue;
    if (!KEYWORDS.has(keyword)) {
      throw new Error(`${where}: unsupported keyword "${keyword}"`);
    }
    const here = `${at}/${escapePointer(keyword)}`;
    switch (keyword) {
      case 'type':
        if (typeof arg !== 'string' || !TYPES.has(arg)) {
          throw new Error(`${where}: "type" must be one of ${[...TYPES].join(', ')}`);
        }
        break;
      case 'properties':
        if (!isPlainObject(arg)) throw new Error(`${where}: "properties" must be an object`);
        for (const [property, sub] of Object.entries(arg)) {
          checkSchema(sub, file, `${here}/${escapePointer(property)}`, schemas, fragments);
        }
        break;
      case 'required':
        if (!Array.isArray(arg) || !arg.every((item) => typeof item === 'string')) {
          throw new Error(`${where}: "required" must be an array of strings`);
        }
        break;
      case 'additionalProperties':
        // `true` stays refused: it is already the default, so it adds nothing.
        if (arg === false) break;
        if (!isPlainObject(arg)) {
          throw new Error(`${where}: "additionalProperties" must be false or a schema`);
        }
        checkSchema(arg, file, here, schemas, fragments);
        break;
      case 'items':
      case 'propertyNames':
        checkSchema(arg, file, here, schemas, fragments);
        break;
      case '$defs':
        if (!isPlainObject(arg)) throw new Error(`${where}: "$defs" must be an object`);
        for (const [name, sub] of Object.entries(arg)) {
          checkSchema(sub, file, `${here}/${escapePointer(name)}`, schemas, fragments);
        }
        break;
      case 'enum':
        if (!Array.isArray(arg)) throw new Error(`${where}: "enum" must be an array`);
        break;
      case 'const':
        break;
      case 'pattern':
        if (typeof arg !== 'string') throw new Error(`${where}: "pattern" must be a string`);
        try {
          new RegExp(arg, 'u');
        } catch (error) {
          throw new Error(`${where}: bad "pattern": ${error.message}`);
        }
        break;
      case 'minItems':
      case 'maxItems':
      case 'minLength':
      case 'maxLength':
      case 'maxProperties':
        if (!Number.isInteger(arg) || arg < 0) {
          throw new Error(`${where}: "${keyword}" must be a non-negative integer`);
        }
        break;
      case 'minimum':
      case 'maximum':
        if (!Number.isFinite(arg)) {
          throw new Error(`${where}: "${keyword}" must be a number`);
        }
        break;
      case 'oneOf':
        if (!Array.isArray(arg) || arg.length === 0) {
          throw new Error(`${where}: "oneOf" must be a non-empty array`);
        }
        arg.forEach((sub, index) => checkSchema(sub, file, `${here}/${index}`, schemas, fragments));
        break;
      case 'uniqueBy':
        if (typeof arg !== 'string' || arg === '') {
          throw new Error(`${where}: "uniqueBy" must be a non-empty string`);
        }
        break;
      case '$ref':
        if (resolveRef(schemas, arg) === undefined) {
          throw new Error(`${where}: "$ref" names no loaded schema: ${String(arg)}`);
        }
        if (arg.includes('#')) fragments.add(arg);
        break;
    }
  }
}

// A `$ref` chain that returns to its start without stepping into `properties`
// or `items` would make `validate` recurse forever on any value.
function checkRefCycles(schemas, fragments) {
  const done = new Set();
  const visit = (ref, chain) => {
    if (chain.includes(ref)) {
      throw new Error(`$ref cycle: ${[...chain, ref].join(' -> ')}`);
    }
    if (done.has(ref)) return;
    for (const next of sameValueRefs(resolveRef(schemas, ref))) visit(next, [...chain, ref]);
    done.add(ref);
  };
  for (const ref of [...Object.keys(schemas), ...fragments]) visit(ref, []);
}

/**
 * The schema a `$ref` names: a loaded file by bare name, or a part of one as
 * `<file>#<JSON Pointer>`, such as `describe.schema.json#/properties/id` or
 * `thread.schema.json#/properties/messages/items/properties/body/items/oneOf/0`.
 * Returns undefined when the file isn't loaded, a step names a missing key or
 * array index, or the pointer doesn't land on an object.
 */
function resolveRef(schemas, ref) {
  if (typeof ref !== 'string') return undefined;
  const [file, pointer] = splitRef(ref);
  if (!Object.hasOwn(schemas, file)) return undefined;
  if (pointer === '') return schemas[file];
  if (!pointer.startsWith('/')) return undefined;
  let target = schemas[file];
  for (const segment of pointer.slice(1).split('/')) {
    if (Array.isArray(target)) {
      // RFC 6901 array index: no sign and no leading zero.
      if (!/^(0|[1-9][0-9]*)$/.test(segment) || Number(segment) >= target.length) return undefined;
      target = target[Number(segment)];
      continue;
    }
    const key = segment.replaceAll('~1', '/').replaceAll('~0', '~');
    if (!isPlainObject(target) || !Object.hasOwn(target, key)) return undefined;
    target = target[key];
  }
  return isPlainObject(target) ? target : undefined;
}

function splitRef(ref) {
  const hash = ref.indexOf('#');
  return hash === -1 ? [ref, ''] : [ref.slice(0, hash), ref.slice(hash + 1)];
}

// The `$ref`s that apply to the same value as `schema` itself.
function sameValueRefs(schema) {
  const refs = '$ref' in schema ? [schema.$ref] : [];
  for (const sub of schema.oneOf ?? []) refs.push(...sameValueRefs(sub));
  return refs;
}

function validateSchema(schemas, schema, value, path, errors) {
  const fail = (at, message) => errors.push({ path: at, message });

  if ('type' in schema && !hasType(value, schema.type)) {
    fail(path, `expected ${schema.type}, got ${jsonType(value)}`);
  }
  if ('enum' in schema && !schema.enum.some((option) => deepEqual(option, value))) {
    fail(path, `must be one of ${JSON.stringify(schema.enum)}`);
  }
  if ('const' in schema && !deepEqual(schema.const, value)) {
    fail(path, `must equal ${JSON.stringify(schema.const)}`);
  }

  if (typeof value === 'string') {
    const length = [...value].length;
    if ('minLength' in schema && length < schema.minLength) {
      fail(path, `must have at least ${schema.minLength} characters`);
    }
    if ('maxLength' in schema && length > schema.maxLength) {
      fail(path, `must have at most ${schema.maxLength} characters`);
    }
    if ('pattern' in schema && !new RegExp(schema.pattern, 'u').test(value)) {
      fail(path, `must match ${schema.pattern}`);
    }
  }

  if (typeof value === 'number') {
    if ('minimum' in schema && value < schema.minimum) {
      fail(path, `must be at least ${schema.minimum}`);
    }
    if ('maximum' in schema && value > schema.maximum) {
      fail(path, `must be at most ${schema.maximum}`);
    }
  }

  if (Array.isArray(value)) {
    if ('minItems' in schema && value.length < schema.minItems) {
      fail(path, `must have at least ${schema.minItems} items`);
    }
    if ('maxItems' in schema && value.length > schema.maxItems) {
      fail(path, `must have at most ${schema.maxItems} items`);
    }
    if ('items' in schema) {
      value.forEach((item, index) => {
        validateSchema(schemas, schema.items, item, `${path}/${index}`, errors);
      });
    }
    if ('uniqueBy' in schema) {
      checkUniqueBy(value, schema.uniqueBy, path, fail);
    }
  }

  if (isPlainObject(value)) {
    if ('maxProperties' in schema && Object.keys(value).length > schema.maxProperties) {
      fail(path, `must have at most ${schema.maxProperties} properties`);
    }
    if ('propertyNames' in schema) {
      for (const key of Object.keys(value)) {
        const nameErrors = [];
        validateSchema(schemas, schema.propertyNames, key, '', nameErrors);
        for (const error of nameErrors) fail(`${path}/${escapePointer(key)}`, `name ${error.message}`);
      }
    }
    const properties = schema.properties ?? {};
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) fail(`${path}/${escapePointer(key)}`, 'is required');
    }
    for (const [key, item] of Object.entries(value)) {
      const at = `${path}/${escapePointer(key)}`;
      if (Object.hasOwn(properties, key)) {
        validateSchema(schemas, properties[key], item, at, errors);
      } else if (schema.additionalProperties === false) {
        fail(at, 'is not allowed');
      } else if (isPlainObject(schema.additionalProperties)) {
        validateSchema(schemas, schema.additionalProperties, item, at, errors);
      }
    }
  }

  if ('oneOf' in schema) {
    const matches = schema.oneOf.filter((sub) => {
      const subErrors = [];
      validateSchema(schemas, sub, value, path, subErrors);
      return subErrors.length === 0;
    }).length;
    if (matches !== 1) {
      fail(path, `must match exactly one oneOf schema, matched ${matches}`);
    }
  }

  if ('$ref' in schema) {
    validateSchema(schemas, resolveRef(schemas, schema.$ref), value, path, errors);
  }
}

// The cross-describe checks below compare an output with the plugin's approved
// `describe`, which no schema can do (ADR-0061 clauses 4 to 6, ADR-0066 clause
// 6). Both values must already have passed the schemas of one protocol
// version. Every id and key quoted in a message comes from the plugin, so each
// goes through JSON.stringify and never reaches a message raw.

const PAGE_KINDS = new Set(['repo.page', 'nav.page']);

// The page kind that a page target with input may open from each place. It
// mirrors the scope rule for `run` targets (ADR-0061 clause 4): a repo place
// opens a page for that repo, and a no-repo place opens a page with no repo.
const PAGE_KIND_AT = { repo: 'repo.page', none: 'nav.page' };

/**
 * The input limits in `schema`, a parsed `pageInput.schema.json`: the most keys
 * (`maxProperties`) and the most characters per value
 * (`additionalProperties.maxLength`) of its `$defs.pageInput`. Throws when
 * either is missing or not a non-negative integer, so a renamed keyword can't
 * lift a limit without notice.
 */
export function pageInputLimits(schema) {
  const input = schema?.$defs?.pageInput;
  const limits = { maxKeys: input?.maxProperties, maxValueLength: input?.additionalProperties?.maxLength };
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isInteger(value) || value < 0) {
      throw new Error(`pageInput schema gives no ${name} limit as a non-negative integer`);
    }
  }
  return limits;
}

const SHIPPED_PAGE_INPUT_LIMITS = pageInputLimits(pageInputSchema);

/**
 * Checks a page target's `input` against `describe` (ADR-0066 clause 6).
 * `place` is as for `actionTargetErrors`. Returns `{ ok: false, reason }` when
 * `pageId` names no `repo.page` or `nav.page`, when the page's kind doesn't fit
 * `place` (`repo` needs a `repo.page` and `none` a `nav.page`), when `input`
 * has more keys or a longer value than the schema allows, or when a key is not
 * in the page's `inputs` or its value is not a string. A page without `inputs`
 * declares none. Input with some, all or none of the declared keys passes, and
 * gives `{ ok: true }`. `options.schema`, a parsed `pageInput.schema.json`,
 * replaces the shipped schema as the source of the limits.
 */
export function checkPageInput(describe, pageId, input, place, options = {}) {
  const limits = options.schema === undefined ? SHIPPED_PAGE_INPUT_LIMITS : pageInputLimits(options.schema);
  const reason = pageInputProblem(pageContributions(describe).get(pageId), pageId, input, place, limits);
  return reason === null ? { ok: true } : { ok: false, reason };
}

function pageContributions(describe) {
  return new Map(
    describe.contributions.filter((contribution) => PAGE_KINDS.has(contribution.kind)).map((contribution) => [contribution.id, contribution]),
  );
}

const undeclaredPage = (pageId) => `page ${JSON.stringify(pageId)} names no repo.page or nav.page contribution`;

// Each problem other than an undeclared page starts with `input`, because
// `src/main/plugins/actionTargets.ts` rewords any problem that starts with
// `page` as an undeclared page.
function pageInputProblem(page, pageId, input, place, limits) {
  if (page === undefined) return undeclaredPage(pageId);
  const id = JSON.stringify(pageId);
  const needed = PAGE_KIND_AT[place];
  if (page.kind !== needed) return `input for page ${id} needs a ${needed} here, but page ${id} is a ${page.kind}`;
  const keys = Object.keys(input);
  if (keys.length > limits.maxKeys) return `input for page ${id} has ${keys.length} keys, but at most ${limits.maxKeys} are allowed`;
  const declared = new Set(page.inputs ?? []);
  for (const key of keys) {
    const value = input[key];
    if (!declared.has(key)) return `input ${JSON.stringify(key)} is not an input of page ${id}`;
    if (typeof value !== 'string') return `input ${JSON.stringify(key)} must be a string, got ${jsonType(value)}`;
    if ([...value].length > limits.maxValueLength) {
      return `input ${JSON.stringify(key)} must have at most ${limits.maxValueLength} characters`;
    }
  }
  return null;
}

// The JSON type a preset value must have for each field kind.
const VALUE_TYPE = { text: 'string', select: 'string', boolean: 'boolean', number: 'number' };

/**
 * Checks each action's `target` in `actions` against `describe`. `place` is
 * `"repo"` for a `repo.card` or `repo.page` output and a repo job's next steps,
 * and `"none"` for a `nav.page` output and a no-repo job's next steps. Returns
 * one message per target that `describe` doesn't back, each starting with the
 * target's JSON Pointer into `actions`, such as `/2/target`. An empty array
 * means every target is backed.
 */
export function actionTargetErrors(describe, actions, place) {
  const pages = pageContributions(describe);
  const declared = new Map((describe.actions ?? []).map((action) => [action.id, action]));
  const errors = [];
  actions.forEach((action, index) => {
    const problem = targetProblem(action.target, pages, declared, place);
    if (problem !== null) errors.push(`/${index}/target: ${problem}`);
  });
  return errors;
}

/**
 * Checks the `target` of each list item in `primitives` against `describe`,
 * with the same rules and `place` as `actionTargetErrors` (ADR-0068 clause 2).
 * Pass a page status's `primitives` or a thread message's `body`. Primitives
 * other than lists, and items without `target`, are skipped. Returns one
 * message per target that `describe` doesn't back, each starting with the
 * target's JSON Pointer into `primitives`, such as `/1/groups/0/items/2/target`.
 * An empty array means every target is backed.
 */
export function listTargetErrors(describe, primitives, place) {
  const pages = pageContributions(describe);
  const declared = new Map((describe.actions ?? []).map((action) => [action.id, action]));
  const errors = [];
  primitives.forEach((primitive, index) => {
    if (primitive.type !== 'list') return;
    primitive.groups.forEach((group, groupIndex) => {
      group.items.forEach((item, itemIndex) => {
        if (!Object.hasOwn(item, 'target')) return;
        const problem = targetProblem(item.target, pages, declared, place);
        if (problem !== null) errors.push(`/${index}/groups/${groupIndex}/items/${itemIndex}/target: ${problem}`);
      });
    });
  });
  return errors;
}

function targetProblem(target, pages, declared, place) {
  if (!Object.hasOwn(target, 'run')) {
    // A page target without input may open any declared page from any place.
    if (Object.hasOwn(target, 'input')) {
      return pageInputProblem(pages.get(target.page), target.page, target.input, place, SHIPPED_PAGE_INPUT_LIMITS);
    }
    return pages.has(target.page) ? null : undeclaredPage(target.page);
  }
  const action = declared.get(target.run);
  const run = JSON.stringify(target.run);
  if (action === undefined) return `run ${run} names no declared action`;
  if (action.scope !== place) return `run ${run} has scope ${JSON.stringify(action.scope)}, but this place needs ${JSON.stringify(place)}`;
  if (!Object.hasOwn(target, 'input')) return null;
  const fields = new Map((action.inputs ?? []).map((field) => [field.id, field]));
  for (const [key, value] of Object.entries(target.input)) {
    const field = fields.get(key);
    if (field === undefined) return `input ${JSON.stringify(key)} is not a field of action ${run}`;
    if (!hasType(value, VALUE_TYPE[field.type])) {
      return `input ${JSON.stringify(key)} must be a ${VALUE_TYPE[field.type]} for a ${field.type} field, got ${jsonType(value)}`;
    }
    if (field.type === 'select' && !field.options.includes(value)) {
      return `input ${JSON.stringify(key)} must be one of ${JSON.stringify(field.options)}`;
    }
  }
  return null;
}

/**
 * Returns one message for each `select` action input whose `default` is not
 * one of its `options`, starting with the default's JSON Pointer into
 * `describe`, such as `/actions/0/inputs/1/default`. The schemas allow
 * `default` only on a `select` action input, so it checks nothing else.
 */
export function describeErrors(describe) {
  const errors = [];
  (describe.actions ?? []).forEach((action, actionIndex) => {
    (action.inputs ?? []).forEach((field, fieldIndex) => {
      if (Object.hasOwn(field, 'default') && !field.options.includes(field.default)) {
        errors.push(
          `/actions/${actionIndex}/inputs/${fieldIndex}/default: ${JSON.stringify(field.default)} is not one of ${JSON.stringify(field.options)}`,
        );
      }
    });
  });
  return errors;
}

// Keys a Map by each value's JSON text, so the check stays linear on a long
// array. Items that aren't objects or lack `key` are skipped.
function checkUniqueBy(items, key, path, fail) {
  const first = new Map();
  items.forEach((item, index) => {
    if (!isPlainObject(item) || !Object.hasOwn(item, key)) return;
    const text = JSON.stringify(item[key]);
    if (first.has(text)) {
      fail(`${path}/${index}/${escapePointer(key)}`, `must be unique, but item ${first.get(text)} has the same value`);
    } else {
      first.set(text, index);
    }
  });
}

function hasType(value, type) {
  if (type === 'integer') return Number.isInteger(value);
  if (type === 'number') return Number.isFinite(value);
  return jsonType(value) === type;
}

function jsonType(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => deepEqual(item, b[index]))
    );
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key]))
  );
}

// RFC 6901: `~` becomes `~0` and `/` becomes `~1`.
function escapePointer(segment) {
  return segment.replaceAll('~', '~0').replaceAll('/', '~1');
}
