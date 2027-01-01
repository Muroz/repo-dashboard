// The view primitives a plugin may print when the app runs it with the
// `status` verb, the command that returns one view's data (see "status" in
// `protocol/SPEC.md` and ADR-0046 clause 2). Typed to match
// `protocol/schemas/primitives/*.schema.json`. These are compile-time shapes
// only: nothing here checks a value at runtime, so a renderer that receives
// plugin output must still treat every field as hostile (ADR-0049 clause 16).
// The job primitives at the end match `protocol/schemas/v1/`. The document
// primitive is not typed here yet.

import type { PluginDecision, PluginStatusActionTarget } from './types';

/** The badge schema's `tone` enum. The list schema's item `tone` uses the same five. */
export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'error';

export interface BadgePrimitive {
  type: 'badge';
  label: string;
  tone: BadgeTone;
}

export interface StatsItem {
  label: string;
  value: string | number;
}

export interface StatsPrimitive {
  type: 'stats';
  title?: string;
  items: StatsItem[];
}

export interface ListItem {
  title: string;
  tone?: BadgeTone;
  detail?: string;
  meta?: string;
  /** Only in version 1 page and job content (ADR-0068 clause 1). */
  target?: ListItemTarget;
}

export interface ListGroup {
  title?: string;
  items: ListItem[];
  /**
   * Only in version 1 page and job content (ADR-0072 clause 1). Absent means
   * false. A group with no title ignores it.
   */
  collapsed?: boolean;
}

export interface ListPrimitive {
  type: 'list';
  title?: string;
  groups: ListGroup[];
}

export type TableCell = string | number;

export interface TablePrimitive {
  type: 'table';
  title?: string;
  columns: string[];
  rows: TableCell[][];
}

export interface CodePrimitive {
  type: 'code';
  title?: string;
  language?: string;
  text: string;
}

/** `text` is one unified diff, lines separated by `\n`. */
export interface DiffPrimitive {
  type: 'diff';
  title?: string;
  text: string;
}

export type PluginPrimitive =
  | BadgePrimitive
  | StatsPrimitive
  | ListPrimitive
  | TablePrimitive
  | CodePrimitive
  | DiffPrimitive;

/** `protocol/schemas/v1/progress.schema.json`. `fraction` runs from 0 to 1. */
export interface ProgressPrimitive {
  type: 'progress';
  phase: string;
  fraction?: number;
  lines?: string[];
}

/** One message of a thread. `time` is an ISO 8601 date and time. */
export interface ThreadMessage {
  id: string;
  from: 'plugin' | 'user';
  time: string;
  /** Any primitive except another thread (ADR-0058 clause 10). */
  body: unknown[];
}

/** `protocol/schemas/v1/thread.schema.json`: a job's conversation, oldest message first. */
export interface ThreadPrimitive {
  type: 'thread';
  id: string;
  acceptsText: boolean;
  messages: ThreadMessage[];
}

/**
 * The version 1 primitives that belong to one job: `decision` (typed as
 * `PluginDecision` in `types.ts`), `progress` and `thread`.
 */
export type JobPrimitive = PluginDecision | ProgressPrimitive | ThreadPrimitive;

/**
 * The `input` of a version 1 page target: string values keyed by the page's
 * declared `inputs` (ADR-0066). The key and length limits live only in
 * `protocol/schemas/v1/pageInput.schema.json`.
 */
export type PageInput = Record<string, string>;

/** A page target as a version 1 action or list item gives it. */
export type PageTarget = { page: string; input?: PageInput };

/** A `{ run }` or `{ run, input }` target, as an action or list item gives it. */
export type RunActionTarget = Extract<PluginStatusActionTarget, { run: string }>;

/** A list item's target: one of the four ADR-0066 clause 2 shapes. */
export type ListItemTarget = PageTarget | RunActionTarget;
