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

/** True when `argument` sets `env` with neither `process.env` nor `E2E_HIDDEN_WINDOW` in it. */
function dropsHiddenWindow(argument: string): boolean {
  // `env:` or shorthand `env`, but not a member such as `blocked.env`.
  const setsEnv = /(?<![.\w$])env\s*[:,}]/.test(argument);
  return setsEnv && !argument.includes('process.env') && !argument.includes(E2E_HIDDEN_WINDOW);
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
  ])('dropsHiddenWindow(%j) is %j', (argument, drops) => {
    expect(dropsHiddenWindow(`{ ${argument} }`)).toBe(drops);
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
