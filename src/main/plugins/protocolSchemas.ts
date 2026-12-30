// The plugin protocol schemas, imported from `protocol/schemas/` so that
// esbuild bundles them into the main process. `protocol/` stays their only
// source (ADR-0046 clause 6). Keys are bare file names, as `loadSchemas` in
// `protocol/validate.mjs` gives them, because a `$ref` names a schema that way.
// Tests check that the keys of each set match the folder listing, so add an
// import here when you add a schema file.

import {
  createProtocolValidator,
  type ProtocolValidation,
  type ProtocolVersion,
  type Schemas,
} from '../../../protocol/validate.mjs';
import versionFile from '../../../protocol/version.json';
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
import listV1 from '../../../protocol/schemas/v1/list.schema.json';
import messageV1 from '../../../protocol/schemas/v1/message.schema.json';
import pageInputV1 from '../../../protocol/schemas/v1/pageInput.schema.json';
import pageStatusV1 from '../../../protocol/schemas/v1/page-status.schema.json';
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
// `v0/describe.schema.json` and `v0/list.schema.json` keep the version 0
// describe and list reachable under names that v1 doesn't take. The version 1
// describe and list `$ref` their fields there, and the card status keeps the
// version 0 list, whose items take no `target` (ADR-0068 clause 1).
export const PROTOCOL_SCHEMAS_V1: Schemas = {
  ...PROTOCOL_SCHEMAS,
  'v0/describe.schema.json': describe,
  'v0/list.schema.json': list,
  'describe.schema.json': describeV1,
  'list.schema.json': listV1,
  'status.schema.json': statusV1,
  'page-status.schema.json': pageStatusV1,
  'pageInput.schema.json': pageInputV1,
  'decision.schema.json': decisionV1,
  'progress.schema.json': progressV1,
  'thread.schema.json': threadV1,
  'run.schema.json': runV1,
  'events.schema.json': eventsV1,
  'cancel.schema.json': cancelV1,
  'answer.schema.json': answerV1,
  'message.schema.json': messageV1,
};

/** The protocol versions `protocol/version.json` lists, the only versions a plugin may declare (ADR-0055 clause 1). */
export const SUPPORTED_PROTOCOL_VERSIONS: readonly number[] = versionFile.supported;

/**
 * True for a version in `SUPPORTED_PROTOCOL_VERSIONS`. A plugin's declared
 * version is hostile, so check it with this before using it to pick schemas
 * (ADR-0055 clause 12).
 */
export const isSupportedProtocolVersion = (value: unknown): value is ProtocolVersion =>
  SUPPORTED_PROTOCOL_VERSIONS.includes(value as number);

export type DeclaredVersion =
  | { ok: true; version: ProtocolVersion }
  | { ok: false; reason: 'missing' | 'unsupported'; message: string };

/**
 * The protocol version that `output`, a `describe` output or a manifest,
 * declares. Fails with `missing` when `output` is not an object or has no
 * `protocolVersion`, and with `unsupported` when it has one that
 * `version.json` doesn't list.
 */
export function declaredProtocolVersion(output: unknown): DeclaredVersion {
  const declared =
    typeof output === 'object' && output !== null && !Array.isArray(output)
      ? (output as Record<string, unknown>).protocolVersion
      : undefined;
  if (isSupportedProtocolVersion(declared)) return { ok: true, version: declared };
  if (declared === undefined) {
    return { ok: false, reason: 'missing', message: `/protocolVersion must be one of ${JSON.stringify(SUPPORTED_PROTOCOL_VERSIONS)}` };
  }
  const shown = typeof declared === 'number' ? String(declared) : `of type ${declared === null ? 'null' : typeof declared}`;
  return {
    ok: false,
    reason: 'unsupported',
    message: `declares protocol version ${shown}, but this app supports only versions ${SUPPORTED_PROTOCOL_VERSIONS.join(' and ')}`,
  };
}

/**
 * Validates plugin output against the schema set of the version passed in,
 * and only that set (ADR-0055 clause 6).
 */
export const validateProtocol = createProtocolValidator(SUPPORTED_PROTOCOL_VERSIONS, {
  0: PROTOCOL_SCHEMAS,
  1: PROTOCOL_SCHEMAS_V1,
});

/** One line for a failed `validateProtocol`: the first mismatch's JSON Pointer, or `(root)`, and its message. */
export function validationErrorText(outcome: Exclude<ProtocolValidation, { ok: true }>): string {
  const first = outcome.error === 'schema mismatch' ? outcome.errors[0] : undefined;
  return first === undefined ? outcome.error : `${first.path || '(root)'} ${first.message}`;
}
