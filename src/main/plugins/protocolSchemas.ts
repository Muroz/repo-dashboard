// The plugin protocol schemas, imported from `protocol/schemas/` so that
// esbuild bundles them into the main process. `protocol/` stays their only
// source (ADR-0046 clause 6). Keys are bare file names, as `loadSchemas` in
// `protocol/validate.mjs` gives them, because a `$ref` names a schema that way.
// Tests check that the keys of each set match the folder listing, so add an
// import here when you add a schema file.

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
import answerV1 from '../../../protocol/schemas/v1/answer.schema.json';
import cancelV1 from '../../../protocol/schemas/v1/cancel.schema.json';
import decisionV1 from '../../../protocol/schemas/v1/decision.schema.json';
import describeV1 from '../../../protocol/schemas/v1/describe.schema.json';
import eventsV1 from '../../../protocol/schemas/v1/events.schema.json';
import messageV1 from '../../../protocol/schemas/v1/message.schema.json';
import progressV1 from '../../../protocol/schemas/v1/progress.schema.json';
import runV1 from '../../../protocol/schemas/v1/run.schema.json';
import statusV1 from '../../../protocol/schemas/v1/status.schema.json';
import threadV1 from '../../../protocol/schemas/v1/thread.schema.json';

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

// Protocol version 1 (ADR-0055): the version 0 files, with each file in
// `protocol/schemas/v1/` taking the place of the version 0 file of the same
// name. The version 0 manifest schema stays and `$ref`s the version 1 describe.
// `v0/describe.schema.json` keeps the version 0 describe reachable under a name
// that v1 doesn't take, so the version 1 describe `$ref`s its fields there.
export const PROTOCOL_SCHEMAS_V1: Schemas = {
  ...PROTOCOL_SCHEMAS,
  'v0/describe.schema.json': describe,
  'describe.schema.json': describeV1,
  'status.schema.json': statusV1,
  'decision.schema.json': decisionV1,
  'progress.schema.json': progressV1,
  'thread.schema.json': threadV1,
  'run.schema.json': runV1,
  'events.schema.json': eventsV1,
  'cancel.schema.json': cancelV1,
  'answer.schema.json': answerV1,
  'message.schema.json': messageV1,
};
