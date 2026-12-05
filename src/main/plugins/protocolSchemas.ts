// The plugin protocol schemas, imported from `protocol/schemas/` so that
// esbuild bundles them into the main process. `protocol/` stays their only
// source (ADR-0046 clause 6). Keys are bare file names, as `loadSchemas` in
// `protocol/validate.mjs` gives them, because a `$ref` names a schema that way.
// A test checks that the keys match the folder listing, so add an import here
// when you add a schema file.

import type { Schemas } from '../../../protocol/validate.mjs';
import describe from '../../../protocol/schemas/describe.schema.json';
import manifest from '../../../protocol/schemas/manifest.schema.json';
import status from '../../../protocol/schemas/status.schema.json';
import badge from '../../../protocol/schemas/primitives/badge.schema.json';
import code from '../../../protocol/schemas/primitives/code.schema.json';
import diff from '../../../protocol/schemas/primitives/diff.schema.json';
import document from '../../../protocol/schemas/primitives/document.schema.json';
import list from '../../../protocol/schemas/primitives/list.schema.json';
import stats from '../../../protocol/schemas/primitives/stats.schema.json';
import table from '../../../protocol/schemas/primitives/table.schema.json';

export const PROTOCOL_SCHEMAS: Schemas = {
  'describe.schema.json': describe,
  'manifest.schema.json': manifest,
  'status.schema.json': status,
  'badge.schema.json': badge,
  'code.schema.json': code,
  'diff.schema.json': diff,
  'document.schema.json': document,
  'list.schema.json': list,
  'stats.schema.json': stats,
  'table.schema.json': table,
};
