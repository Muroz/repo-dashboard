// Builds the argv of each job verb. `runner.ts` spawns with it; it lives apart
// from the runner so tests that may not import the runner (ADR-0047 clause 9)
// can check the exact argv a request becomes. It spawns nothing.

import path from 'node:path';
import { validateProtocol } from './protocolSchemas';

/**
 * One call of a job verb, the five verbs a version 1 plugin answers to start
 * and follow jobs (`protocol/SPEC.md`, "Job verbs").
 */
export type JobCall =
  | {
      verb: 'run';
      actionId: string;
      repoRealpath?: string;
      /**
       * The values the plugin gets, keyed by input id: the user's form values,
       * merged with any checked preset input. Sent as `--input` with their
       * `JSON.stringify`.
       */
      input?: Record<string, unknown>;
    }
  | { verb: 'events'; jobId: string; after: number }
  | { verb: 'cancel'; jobId: string }
  | { verb: 'answer'; jobId: string; decisionId: string; choice: string; notes?: string }
  | { verb: 'message'; jobId: string; text: string };

/**
 * The argv for `call`, in the forms `protocol/SPEC.md` gives, or why the call
 * is malformed. A request that came over IPC may not match its type, so this
 * function checks each field. Every value is one argv element (ADR-0057 clause 17).
 */
export function jobCallArgs(call: JobCall): string[] | string {
  const isText = (value: unknown): value is string => typeof value === 'string';
  // Rejects an empty id, or one with a leading dash that the plugin's argument
  // parser could read as an option. Notes and reply text are the user's own
  // words, so they may start with a dash.
  const isId = (value: unknown): value is string => isText(value) && value !== '' && !value.startsWith('-');
  if (call.verb === 'run') {
    const { actionId, repoRealpath, input } = call;
    if (!isId(actionId)) return 'The action id is empty or starts with a dash.';
    if (repoRealpath !== undefined && !(isText(repoRealpath) && path.isAbsolute(repoRealpath))) {
      return 'The repo path is not absolute.';
    }
    if (input !== undefined && (typeof input !== 'object' || input === null || Array.isArray(input))) {
      return 'The input is not an object.';
    }
    return [
      'run',
      actionId,
      ...(repoRealpath === undefined ? [] : ['--repo', repoRealpath]),
      ...(input === undefined ? [] : ['--input', JSON.stringify(input)]),
    ];
  }

  // Checked against the `run` schema itself, which holds the only copy of the
  // job id pattern (ADR-0056 clause 9).
  const { jobId } = call as { jobId: unknown };
  if (!validateProtocol('run.schema.json', { protocolVersion: 1, jobId }, 1).ok) {
    return 'The job id does not match the run schema.';
  }
  const job = jobId as string;
  switch (call.verb) {
    case 'events':
      if (!Number.isSafeInteger(call.after) || call.after < 0) return 'The event number is not a whole number of 0 or more.';
      return ['events', '--job', job, '--after', String(call.after)];
    case 'cancel':
      return ['cancel', '--job', job];
    case 'answer': {
      const { decisionId, choice, notes } = call;
      if (!isId(decisionId) || !isId(choice)) return 'The decision or choice id is empty or starts with a dash.';
      if (notes !== undefined && !isText(notes)) return 'The notes are not text.';
      const withNotes = notes === undefined || notes === '' ? [] : ['--notes', notes];
      return ['answer', '--job', job, '--decision', decisionId, '--choice', choice, ...withNotes];
    }
    case 'message':
      if (!isText(call.text)) return 'The reply is not text.';
      return ['message', '--thread', job, '--text', call.text];
    default:
      return 'Unknown job verb.';
  }
}
