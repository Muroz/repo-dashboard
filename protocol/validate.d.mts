export interface ValidationError {
  /** JSON Pointer to the failing value, such as `/primitives/0/tone`. */
  path: string;
  message: string;
}

/** Parsed schemas keyed by file name, such as `badge.schema.json`. */
export type Schemas = Record<string, unknown>;

export type Validate = (schemaName: string, value: unknown) => ValidationError[];

/** The versions that `protocol/version.json` lists in `supported`. */
export type ProtocolVersion = 0 | 1;

export type ProtocolValidation =
  | { ok: true }
  | { ok: false; error: 'unsupported protocol version' }
  | { ok: false; error: 'schema mismatch'; errors: ValidationError[] };

export type ValidateProtocol = (schemaName: string, value: unknown, version: ProtocolVersion) => ProtocolValidation;

/** Where an action appears: on a repo (`repo.card`, `repo.page`, a repo job) or not (`nav.page`, a no-repo job). */
export type ActionPlace = 'repo' | 'none';

/**
 * Where a page target appears, which decides the page kind it may open with
 * input: `repo` needs a `repo.page` and `none` a `nav.page`.
 */
export type PagePlace = ActionPlace;

/** The parts of a `describe` that the cross-describe checks read. */
export interface DescribeForChecks {
  contributions: readonly { kind: string; id: string; inputs?: readonly string[] }[];
  actions?: readonly {
    id: string;
    scope: string;
    inputs?: readonly { id: string; type: string; options?: readonly string[]; default?: string }[];
  }[];
}

/** An action as a status output or a `done` event's next steps hold it. */
export interface ActionWithTarget {
  target:
    | { page: string; input?: Readonly<Record<string, string>> }
    | { run: string; input?: Readonly<Record<string, string | number | boolean>> };
}

export type PageInputCheck = { ok: true } | { ok: false; reason: string };

/** The parts of a parsed `pageInput.schema.json` that hold the input limits. */
export interface PageInputSchema {
  $defs: { pageInput: { maxProperties: number; additionalProperties: { maxLength: number } } };
}

export interface PageInputLimits {
  maxKeys: number;
  maxValueLength: number;
}

export function pageInputLimits(schema: PageInputSchema): PageInputLimits;

export function checkPageInput(
  describe: DescribeForChecks,
  pageId: string,
  input: Readonly<Record<string, unknown>>,
  place: PagePlace,
  options?: { schema?: PageInputSchema },
): PageInputCheck;

export function actionTargetErrors(
  describe: DescribeForChecks,
  actions: readonly ActionWithTarget[],
  place: ActionPlace,
): string[];

/** A primitive as a page status or a thread message body holds it. Only `type` and a list's `groups` are read. */
export interface PrimitiveWithTargets {
  type: string;
  groups?: readonly { items: readonly { title: string; target?: ActionWithTarget['target'] }[] }[];
  [field: string]: unknown;
}

export function listTargetErrors(
  describe: DescribeForChecks,
  primitives: readonly PrimitiveWithTargets[],
  place: ActionPlace,
): string[];

export function describeErrors(describe: DescribeForChecks): string[];

export function createValidator(schemas: Schemas): Validate;

export function createProtocolValidator(
  supported: readonly number[],
  schemaSets: Readonly<Record<number, Schemas>>,
): ValidateProtocol;

export function loadSchemas(dir: string): Schemas;

export function loadProtocolSchemas(protocolDir: string): {
  supported: number[];
  schemaSets: Record<number, Schemas>;
};
