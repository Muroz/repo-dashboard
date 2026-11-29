// The only git argument lists `runGit` will run. ADR-0001 limits the app to
// these read-only commands. Each shape matches the whole argument list, so a
// leading global option such as `-c` or `--exec-path`, or any extra argument,
// fails the check.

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
