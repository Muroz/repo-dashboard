// `npm run lint:styles` (ADR-0017 clause 3). Files in stylelint.pending.json
// still hold literal values and wait for the task that moves them to tokens.
// T-039 deletes that list. Task IDs refer to entries in plan/tasks.yaml.

import { readFileSync } from 'node:fs';

/** @type {string[]} */
const pending = JSON.parse(readFileSync(new URL('./stylelint.pending.json', import.meta.url), 'utf8'));

export default {
  plugins: ['./tools/stylelint/no-literal-style-values.mjs'],
  rules: {
    'repo-dashboard/no-literal-style-values': true,
  },
  ignoreFiles: ['src/renderer/styles/tokens.css', ...pending.filter((file) => file.endsWith('.css'))],
};
