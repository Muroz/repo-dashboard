import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { E2E_HIDDEN_WINDOW } from '../../src/main/e2eLog';

// An `_electron.launch` call with its own `env` replaces the inherited
// environment, so it drops the `E2E_HIDDEN_WINDOW` that the Playwright config
// sets, and its app shows a window. This test finds such calls.

const E2E_DIR = path.join(import.meta.dirname, '../../e2e');
const LAUNCH = '_electron.launch(';

/** The text between the parentheses of each `_electron.launch(` call in `source`. */
function launchArguments(source: string): string[] {
  const found: string[] = [];
  let at = source.indexOf(LAUNCH);
  while (at !== -1) {
    const start = at + LAUNCH.length;
    let depth = 1;
    let end = start;
    for (; end < source.length && depth > 0; end++) {
      if (source[end] === '(') depth++;
      else if (source[end] === ')') depth--;
    }
    if (depth !== 0) throw new Error(`Unclosed ${LAUNCH} at offset ${at}`);
    found.push(source.slice(start, end - 1));
    at = source.indexOf(LAUNCH, end);
  }
  return found;
}

/**
 * The top-level entries of the object literal `source`, trimmed and with
 * comments cut, or `undefined` when `source` isn't an object literal. A comma
 * inside brackets, a string or a template literal doesn't split an entry.
 */
function objectEntries(source: string): string[] | undefined {
  const text = source.trim();
  if (!text.startsWith('{') || !text.endsWith('}')) return undefined;
  const entries: string[] = [];
  let entry = '';
  let depth = 0;
  for (let i = 1; i < text.length - 1; i++) {
    const c = text.charAt(i);
    const next = text[i + 1];
    if (c === '/' && (next === '/' || next === '*')) {
      const end = next === '/' ? text.indexOf('\n', i) : text.indexOf('*/', i + 2) + 1;
      i = end <= 0 ? text.length : end;
      entry += ' ';
    } else if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === '\\' ? 2 : 1;
      entry += text.slice(i, j + 1);
      i = j;
    } else if (c === ',' && depth === 0) {
      entries.push(entry.trim());
      entry = '';
    } else {
      if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) depth--;
      entry += c;
    }
  }
  entries.push(entry.trim());
  return entries.filter((e) => e !== '');
}

// An entry that spreads the whole of `process.env`, not one member of it.
const SPREADS_PROCESS_ENV = /^\.\.\.\s*process\.env$/;
// An entry whose key is the variable, plain, quoted or computed from the imported constant.
const HIDDEN_WINDOW_KEY = new RegExp(
  `^(?:${E2E_HIDDEN_WINDOW}|'${E2E_HIDDEN_WINDOW}'|"${E2E_HIDDEN_WINDOW}"|\\[${E2E_HIDDEN_WINDOW}\\])\\s*:`,
);

/**
 * True when `envSource`, the source of an `env` value, is an object literal
 * with a top-level entry that spreads `process.env` or sets the
 * `E2E_HIDDEN_WINDOW` key.
 */
function passesHiddenWindow(envSource: string): boolean {
  return (objectEntries(envSource) ?? []).some((e) => SPREADS_PROCESS_ENV.test(e) || HIDDEN_WINDOW_KEY.test(e));
}

/**
 * The source of the top-level `env` value in the object literal `argument`:
 * `''` for shorthand `env`, `undefined` when there is no `env` entry.
 */
function envSource(argument: string): string | undefined {
  for (const entry of objectEntries(argument) ?? []) {
    if (entry === 'env') return '';
    const value = /^env\s*:([\s\S]*)$/.exec(entry)?.[1];
    if (value !== undefined) return value.trim();
  }
  return undefined;
}

/** True when `argument` sets `env` and doesn't pass `E2E_HIDDEN_WINDOW` through. */
function dropsHiddenWindow(argument: string): boolean {
  const env = envSource(argument);
  return env !== undefined && !passesHiddenWindow(env);
}

function e2eFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return e2eFiles(full);
    return entry.name.endsWith('.ts') ? [full] : [];
  });
}

describe('the e2e launch check', () => {
  it.each([
    ['env: { HOME: home }', true],
    ['env', true],
    ['env, cwd: APP_DIR', true],
    ['env: { ...process.env, HOME: home }', false],
    [`env: { ...inherited, ${E2E_HIDDEN_WINDOW}: process.env.${E2E_HIDDEN_WINDOW} }`, false],
    [`env: { ${E2E_HIDDEN_WINDOW}: '0', HOME: home }`, false],
    ['args: [APP_DIR], cwd: APP_DIR', false],
    ['env: { ...blocked.env }', true],
    ['args: [...blocked.args], cwd: blocked.env.HOME', false],
    ['env: { HOME: process.env.HOME }', true],
    // The key or spread counts only as a top-level entry of the `env` object.
    [`env: { HOME: home }, other: { ${E2E_HIDDEN_WINDOW}: '1' }`, true],
    [`${E2E_HIDDEN_WINDOW}: '1', env: { HOME: home }`, true],
    ['...process.env, env: { HOME: home }', true],
    ['env: { HOME: home }, extra: { ...process.env }', true],
    [`env: { HOME: { ${E2E_HIDDEN_WINDOW}: '1' } }`, true],
    [`env: { HOME: home, FLAG: f({ ...process.env }) }`, true],
    [`env: { HOME: "{ ${E2E_HIDDEN_WINDOW}: 1, ...process.env }" }`, true],
    [`env: { HOME: home /* , ${E2E_HIDDEN_WINDOW}: '1' */ }`, true],
    [`env: { HOME: home, // , ${E2E_HIDDEN_WINDOW}: '1'\n }`, true],
    [`options: { env: { ${E2E_HIDDEN_WINDOW}: '1' } }`, false],
    // Ordinary launches with other keys around `env` still pass.
    ["args: [APP_DIR, `--x=${dir}`], cwd: APP_DIR, env: { ...process.env, HOME: home }, colorScheme: null", false],
    [`env: { HOME: 'a,b', [${E2E_HIDDEN_WINDOW}]: '1' }, cwd: APP_DIR`, false],
    // A comma inside a string or template literal, escaped quotes included, doesn't end the entry.
    [`env: { HOME: \`a, ${E2E_HIDDEN_WINDOW}: 1\` }`, true],
    [`env: { HOME: \`a, \${b}, ${E2E_HIDDEN_WINDOW}: 1\` }`, true],
    ["env: { HOME: 'it\\'s, ...process.env' }", true],
    ['env: { HOME: "say \\", ...process.env" }', true],
    [`env: { HOME: 'a\\', b', [${E2E_HIDDEN_WINDOW}]: '1' }`, false],
    [`env: { HOME: "a\\", b", [${E2E_HIDDEN_WINDOW}]: '1' }`, false],
    [`env: { HOME: \`a\\\`, b\`, [${E2E_HIDDEN_WINDOW}]: '1' }`, false],
    [`env: { HOME: "a\\\\", [${E2E_HIDDEN_WINDOW}]: '1' }`, false],
    [`env: { HOME: \`a, \${b}\`, [${E2E_HIDDEN_WINDOW}]: '1' }`, false],
  ])('dropsHiddenWindow(%j) is %j', (argument, drops) => {
    expect(dropsHiddenWindow(`{ ${argument} }`)).toBe(drops);
  });

  it.each([
    // Entries that read part of process.env, or an env value that isn't an object literal, don't pass the whole environment.
    ['{ HOME: process.env.HOME }', false],
    ["{ HOME: process.env['HOME'] }", false],
    ['{ HOME: process.env["HOME"] }', false],
    ['{ HOME: process.env?.HOME }', false],
    [`{ HOME: process.env.HOME, FLAG: process.env.${E2E_HIDDEN_WINDOW} }`, false],
    [`{ HOME: process.env[${E2E_HIDDEN_WINDOW}] }`, false],
    ['{ ...process.env.HOME }', false],
    ["{ ...process.env['HOME'] }", false],
    ["{ ...process.env ['HOME'] }", false],
    ['{ ...process.env?.HOME }', false],
    ['{ ...process.envCopy }', false],
    ['{ HOME }', false],
    ['{ ...(({ HOME }) => ({ HOME }))(process.env) }', false],
    ["{ ...pick(process.env, 'HOME') }", false],
    ['(({ HOME }) => ({ HOME }))(process.env)', false],
    ['inherited', false],
    // The whole environment, or the variable by name.
    ['{ ...process.env }', true],
    ['{ ... process.env }', true],
    ["{ ...process.env, FOO: '1' }", true],
    ['{ HOME: home, ...process.env }', true],
    [`{ ${E2E_HIDDEN_WINDOW}: '1' }`, true],
    [`{ '${E2E_HIDDEN_WINDOW}': '1' }`, true],
    [`{ "${E2E_HIDDEN_WINDOW}": '1' }`, true],
    [`{ HOME: home, [${E2E_HIDDEN_WINDOW}]: '1' }`, true],
    [`{ HOME: home,\n  ${E2E_HIDDEN_WINDOW} : '1' }`, true],
    [`{ HOME: home,\n  // why, and ''\n  /* and */ [${E2E_HIDDEN_WINDOW}]: '1' }`, true],
  ])('passesHiddenWindow(%j) is %j', (envSource, passes) => {
    expect(passesHiddenWindow(envSource)).toBe(passes);
  });

  it('finds the whole argument of each call, nested parentheses included', () => {
    const source = `
      const a = await _electron.launch({ args: [path.join(dir, 'x')], env: { HOME: f(g()) } });
      const b = await _electron.launch({ cwd: APP_DIR });
    `;
    const found = launchArguments(source);
    expect(found).toEqual([
      "{ args: [path.join(dir, 'x')], env: { HOME: f(g()) } }",
      '{ cwd: APP_DIR }',
    ]);
    expect(found.map(dropsHiddenWindow)).toEqual([true, false]);
  });

  it('passes E2E_HIDDEN_WINDOW through in every e2e launch that sets env', () => {
    const offenders: string[] = [];
    let calls = 0;
    for (const file of e2eFiles(E2E_DIR)) {
      for (const argument of launchArguments(readFileSync(file, 'utf8'))) {
        calls++;
        if (dropsHiddenWindow(argument)) offenders.push(`${path.relative(E2E_DIR, file)}: ${argument}`);
      }
    }
    // Guards against a path or pattern that silently matches nothing.
    expect(calls).toBeGreaterThan(10);
    expect(offenders).toEqual([]);
  });
});
