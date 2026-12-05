export interface ValidationError {
  /** JSON Pointer to the failing value, such as `/primitives/0/tone`. */
  path: string;
  message: string;
}

/** Parsed schemas keyed by file name, such as `badge.schema.json`. */
export type Schemas = Record<string, unknown>;

export type Validate = (schemaName: string, value: unknown) => ValidationError[];

export function createValidator(schemas: Schemas): Validate;

export function loadSchemas(dir: string): Schemas;
