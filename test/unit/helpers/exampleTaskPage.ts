// Runs the example plugin's `task` view, so renderer tests can draw exactly
// what the plugin prints. The path comes from the working folder because
// under jsdom `URL` is jsdom's own, which `fileURLToPath` refuses.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import type { PluginStatus } from '../../../src/shared/types';

const EXAMPLE_PLUGIN = path.resolve('protocol/examples/example-plugin/plugin.mjs');

/** The example plugin's `status --view task` output for `input`. Throws when the plugin fails. */
export function exampleTaskStatus(input: Readonly<Record<string, string>>): PluginStatus {
  const result = spawnSync(EXAMPLE_PLUGIN, ['status', '--view', 'task', '--input', JSON.stringify(input)], { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0 || result.stderr !== '') throw new Error(`the example plugin exited ${String(result.status)}: ${result.stderr}`);
  return JSON.parse(result.stdout) as PluginStatus;
}
