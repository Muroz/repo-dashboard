#!/usr/bin/env node
// The example plugin for protocol version 0. It answers `describe` and
// `status` with fixed data. Its `describe` output declares every contribution
// kind, and its views together use every view primitive. See ../../SPEC.md.
//
// It imports nothing and uses only the `process` global, so it never touches
// the file system: `--repo` is read as a string, and the folder need not exist.

const DESCRIBE = {
  id: 'example',
  name: 'Example',
  version: '0.1.0',
  protocolVersion: 0,
  contributions: [
    { kind: 'repo.card', id: 'example-card', title: 'Example', view: 'card', when: { files: ['.flows.yaml'] } },
    { kind: 'repo.page', id: 'example-page', title: 'Example detail', view: 'page' },
    { kind: 'nav.page', id: 'example-nav', title: 'Example overview', view: 'nav', statusOnRefresh: false },
    { kind: 'settings.section', id: 'example-settings', title: 'Example' },
  ],
  settingsFields: [
    { id: 'label', label: 'Label', type: 'text', description: 'Any text. The example plugin never reads it.' },
    { id: 'enabled', label: 'Show extra rows', type: 'boolean' },
    { id: 'limit', label: 'Rows to show', type: 'number' },
    { id: 'sort', label: 'Sort by', type: 'select', options: ['name', 'updated'] },
  ],
  capabilities: { writesFiles: false, usesNetwork: false, runsCommandsInRepos: false },
};

/**
 * The last part of a path, found by splitting the string. A trailing `/` is
 * ignored. A path made only of slashes, such as `/`, has no part and is
 * returned whole.
 */
function baseName(path) {
  return path.split('/').filter((part) => part !== '').pop() ?? path;
}

const VIEWS = {
  card: () => ({
    protocolVersion: 0,
    primitives: [
      { type: 'badge', label: 'Example', tone: 'success' },
      { type: 'stats', items: [{ label: 'Runs', value: 3 }, { label: 'State', value: 'idle' }] },
    ],
    actions: [
      { label: 'Open detail', target: { page: 'example-page' } },
      { label: 'Overview', target: { page: 'example-nav' } },
    ],
  }),
  page: (repo) => ({
    protocolVersion: 0,
    primitives: [
      {
        type: 'list',
        title: 'Repo',
        groups: [{ items: [repo === undefined || repo === '' ? { title: 'No repo given' } : { title: baseName(repo), detail: repo }] }],
      },
      { type: 'table', title: 'Runs', columns: ['Run', 'Tokens'], rows: [['first', 1200], ['second', 'n/a']] },
      { type: 'code', title: 'Log', language: 'text', text: 'ok 1 - example\n' },
    ],
  }),
  nav: () => ({
    protocolVersion: 0,
    primitives: [
      { type: 'diff', title: 'Change', text: '--- a/example\n+++ b/example\n@@ -1 +1 @@\n-old\n+new\n' },
      { type: 'document', title: 'About', markdown: '# Example\n\nA plugin that returns **fixed** data.\n' },
    ],
  }),
};

/**
 * Writes one line to stderr and sets exit code 2, the code for bad usage.
 * Callers quote argv values with JSON.stringify, so a newline in one can't
 * split the line.
 */
function fail(message) {
  process.stderr.write(`example plugin: ${message}\n`);
  process.exitCode = 2;
}

/** Reads `--name value` pairs. Returns undefined, after reporting why, on anything else. */
function readOptions(args) {
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i];
    const value = args[i + 1];
    if (name !== '--view' && name !== '--repo') {
      fail(`unknown option ${JSON.stringify(name)}`);
      return undefined;
    }
    if (value === undefined) {
      fail(`${name} needs a value`);
      return undefined;
    }
    options[name.slice(2)] = value;
  }
  return options;
}

function main(argv) {
  const [verb, ...args] = argv;
  if (verb === 'describe' && args.length === 0) {
    process.stdout.write(`${JSON.stringify(DESCRIBE)}\n`);
    return;
  }
  if (verb !== 'status') {
    fail(`usage: plugin.mjs describe | plugin.mjs status --view <id> [--repo <path>]`);
    return;
  }
  const options = readOptions(args);
  if (options === undefined) return;
  if (options.view === undefined) {
    fail('status needs --view');
    return;
  }
  if (!Object.hasOwn(VIEWS, options.view)) {
    fail(`unknown view ${JSON.stringify(options.view)}`);
    return;
  }
  process.stdout.write(`${JSON.stringify(VIEWS[options.view](options.repo))}\n`);
}

main(process.argv.slice(2));
