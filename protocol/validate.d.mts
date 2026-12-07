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
