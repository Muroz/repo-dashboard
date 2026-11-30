// stylelint.pending.json lists the renderer files that still hold literal
// style values. Each waits for the task that moves the file to tokens: T-035,
// T-036 or T-038. T-039 deletes the list. Task IDs refer to entries in
// plan/tasks.yaml.

import { readFileSync } from 'node:fs';
import path from 'node:path';

export const PENDING_PATH = path.resolve('stylelint.pending.json');

export function readPendingList(): string[] {
  const parsed: unknown = JSON.parse(readFileSync(PENDING_PATH, 'utf8'));
  if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === 'string')) {
    throw new Error('stylelint.pending.json must be an array of repo-relative paths');
  }
  return parsed;
}
