// The only git argument lists `runGit` will run. ADR-0001 limits the app to
// these read-only commands. Each shape matches the whole argument list, so a
// leading global option such as `-c` or `--exec-path`, or any extra argument,
// fails the check.

import { MAX_LISTED_COMMITS } from '../../shared/types';

export type ValidationResult = { ok: true } | { ok: false; reason: string };

const REV_PARSE_FLAGS = new Set([
  '--show-toplevel',
  '--git-dir',
  '--git-common-dir',
  // Makes the --git-dir and --git-common-dir that follow print absolute paths.
  '--path-format=absolute',
  '--abbrev-ref',
  '--is-inside-work-tree',
  '--is-bare-repository',
  '--show-prefix',
  '--verify',
  '-q',
  'HEAD',
]);

const FIXED_COMMANDS: readonly (readonly string[])[] = [
  ['status', '--porcelain=v2', '--branch'],
  ['remote', '-v'],
  ['worktree', 'list', '--porcelain'],
];

/**
 * The format of the ranged log (ADR-0010 clause 2): short hash, subject, author
 * name and strict ISO author date, each followed by NUL. NUL cannot appear in
 * any of them, so it splits the fields safely. It has no `%G` placeholder
 * (ADR-0006 clause 5).
 */
export const COMMIT_LOG_FORMAT = '%h%x00%s%x00%an%x00%aI%x00';

/** `@{upstream}..HEAD` lists the ahead commits, `HEAD..@{upstream}` the behind ones. */
export const COMMIT_LOG_RANGES = ['@{upstream}..HEAD', 'HEAD..@{upstream}'] as const;

// The format and range are compared as whole strings, so only the fixed format
// and the two ranges pass. The count must be a plain decimal from 1 to 100.
function checkRangedLog(rest: readonly string[]): string | null {
  const [noSignature, format, maxCount, range] = rest;
  if (rest.length !== 4 || noSignature !== '--no-show-signature') {
    return 'log must be exactly: log --no-show-signature --format=… --max-count=<n> <range>';
  }
  if (format !== `--format=${COMMIT_LOG_FORMAT}`) return 'log format is not the commit list format';
  const count = /^--max-count=([1-9][0-9]{0,2})$/.exec(maxCount ?? '');
  if (count === null || Number(count[1]) > MAX_LISTED_COMMITS) {
    return `log --max-count must be an integer from 1 to ${MAX_LISTED_COMMITS}`;
  }
  if (!(COMMIT_LOG_RANGES as readonly (string | undefined)[]).includes(range)) {
    return 'log range must be @{upstream}..HEAD or HEAD..@{upstream}';
  }
  return null;
}

function sameArgs(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((arg, i) => arg === b[i]);
}

function checkFormat(arg: string | undefined): string | null {
  const template = arg?.startsWith('--format=')
    ? arg.slice('--format='.length)
    : arg?.startsWith('--pretty=format:')
      ? arg.slice('--pretty=format:'.length)
      : undefined;
  if (template === undefined) {
    return 'log -1 needs exactly one --format=… or --pretty=format:… argument';
  }
  if (/[\0\r\n]/.test(template)) return 'log format contains NUL or a line break';
  if (usesSignaturePlaceholder(template)) {
    return 'log format must not use %G signature placeholders';
  }
  return null;
}

// %G placeholders make git run gpg to check the commit signature. `%%` is a
// literal percent, so `%%G` is safe. git allows one `+`, `-` or space between
// `%` and the placeholder, so `%+GS` still runs gpg.
function usesSignaturePlaceholder(template: string): boolean {
  for (let i = 0; i < template.length; i++) {
    if (template[i] !== '%') continue;
    let next = i + 1;
    if (template[next] === '%') {
      i = next;
      continue;
    }
    if (template[next] === '+' || template[next] === '-' || template[next] === ' ') next++;
    if (template[next] === 'G') return true;
  }
  return false;
}

export function validateGitArgs(args: readonly string[]): ValidationResult {
  const [command, ...rest] = args;
  if (command === undefined) return { ok: false, reason: 'no git command given' };
  if (command.startsWith('-')) {
    return { ok: false, reason: `global option ${command} is not allowed` };
  }

  if (FIXED_COMMANDS.some((allowed) => sameArgs(args, allowed))) return { ok: true };

  if (command === 'log') {
    if (rest[0] === '--no-show-signature') {
      const problem = checkRangedLog(rest);
      return problem ? { ok: false, reason: problem } : { ok: true };
    }
    if (rest.length !== 2 || rest[0] !== '-1') {
      return { ok: false, reason: 'log must be exactly: log -1 --format=…' };
    }
    const problem = checkFormat(rest[1]);
    return problem ? { ok: false, reason: problem } : { ok: true };
  }

  if (command === 'rev-parse') {
    if (rest.length === 0) return { ok: false, reason: 'rev-parse needs at least one flag' };
    const unknown = rest.find((flag) => !REV_PARSE_FLAGS.has(flag));
    return unknown === undefined
      ? { ok: true }
      : { ok: false, reason: `rev-parse argument ${unknown} is not allowed` };
  }

  return { ok: false, reason: `git ${args.join(' ')} is not on the read-only allowlist` };
}
