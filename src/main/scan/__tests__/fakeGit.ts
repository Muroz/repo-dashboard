// A stand-in for `runGit` that answers each allowlisted command with canned
// output, so orchestrator tests run without a git binary.

import type { GitResult } from '../../git/runGit';
import type { ScanEvent } from '../../../shared/types';

export interface FakeGitOptions {
  /** How long each call takes. */
  delayMs?: number | ((repoPath: string) => number);
  /** Makes `git status` fail for these repo paths. */
  failStatus?: ReadonlySet<string>;
  /** Makes `git rev-parse` fail for these repo paths. */
  failRevParse?: ReadonlySet<string>;
  /** Replaces what `rev-parse --git-dir --git-common-dir` prints. */
  gitDirsStdout?: string;
  /** Makes `git worktree list` fail for these repo paths. */
  failWorktree?: ReadonlySet<string>;
  /**
   * Repo paths whose branch has no commit yet: `git status` prints
   * `# branch.oid (initial)`, and `git log` fails as real git does.
   */
  initial?: ReadonlySet<string>;
  /** Makes `git status` report an `origin/main` upstream with these counts. */
  upstream?: { ahead: number; behind: number };
  /** Linked worktree path to its main repo path. */
  linked?: ReadonlyMap<string, string>;
  /** Makes `git remote -v` print nothing for these repo paths. */
  noRemote?: ReadonlySet<string>;
  /** Gives `origin` this fetch URL for these repo paths, in place of `https://example.com/r.git`. */
  remotes?: ReadonlyMap<string, string>;
  /** Makes `git fetch` fail with this result's error for these repo paths. */
  failFetch?: ReadonlyMap<string, GitResult & { ok: false }>;
  onCall?: (repoPath: string, args: readonly string[]) => void;
  onSettle?: (repoPath: string, args: readonly string[]) => void;
}

const ok = (stdout: string): GitResult => ({ ok: true, stdout });

const block = (p: string): string => `worktree ${p}\nHEAD 1234567890abcdef\nbranch refs/heads/main\n`;

export function fakeGit(options: FakeGitOptions = {}) {
  const linked = options.linked ?? new Map<string, string>();

  const failures: Record<string, ReadonlySet<string> | undefined> = {
    status: options.failStatus,
    'rev-parse': options.failRevParse,
    worktree: options.failWorktree,
  };

  const answer = (repoPath: string, args: readonly string[]): GitResult => {
    if (failures[args[0]!]?.has(repoPath)) {
      return {
        ok: false,
        error: { kind: 'exit', message: 'git exited with code 128', args, stderr: '', exitCode: 128 },
      };
    }
    switch (args[0]) {
      case 'status': {
        const { upstream } = options;
        const tracking =
          upstream === undefined
            ? ''
            : `# branch.upstream origin/main\n# branch.ab +${upstream.ahead} -${upstream.behind}\n`;
        const oid = options.initial?.has(repoPath) ? '(initial)' : '1234567890abcdef';
        return ok(`# branch.oid ${oid}\n# branch.head main\n${tracking}? new.txt\n`);
      }
      case 'log':
        if (options.initial?.has(repoPath)) {
          return {
            ok: false,
            error: { kind: 'exit', message: 'git exited with code 128', args, stderr: '', exitCode: 128 },
          };
        }
        return ok('Initial\0Tester\x002026-01-01T00:00:00+00:00\n');
      case 'remote': {
        if (options.noRemote?.has(repoPath)) return ok('');
        const url = options.remotes?.get(repoPath) ?? 'https://example.com/r.git';
        return ok(`origin\t${url} (fetch)\norigin\t${url} (push)\n`);
      }
      case 'fetch':
        return options.failFetch?.get(repoPath) ?? ok('');
      case 'worktree': {
        const main = linked.get(repoPath) ?? repoPath;
        const children = [...linked].filter(([, m]) => m === main).map(([wt]) => wt);
        return ok([main, ...children].map(block).join('\n'));
      }
      case 'rev-parse': {
        if (args.includes('--git-common-dir') && args.includes('--path-format=absolute')) {
          const main = linked.get(repoPath);
          return main === undefined
            ? ok(`${repoPath}/.git\n${repoPath}/.git\n`)
            : ok(`${main}/.git\n${main}/.git/worktrees/wt\n`);
        }
        // The config lookup before a fast-forward check.
        if (args.length === 3 && args[1] === '--git-dir' && args[2] === '--git-common-dir') {
          return ok(options.gitDirsStdout ?? `${repoPath}/.git\n${repoPath}/.git\n`);
        }
        return ok('');
      }
      default:
        throw new Error(`fake git got an unexpected command: ${args.join(' ')}`);
    }
  };

  return async (repoPath: string, args: readonly string[]): Promise<GitResult> => {
    options.onCall?.(repoPath, args);
    const delay = typeof options.delayMs === 'function' ? options.delayMs(repoPath) : options.delayMs ?? 0;
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    options.onSettle?.(repoPath, args);
    return answer(repoPath, args);
  };
}

type Git = (repoPath: string, args: readonly string[]) => Promise<GitResult>;

/**
 * Wraps `git` to record the highest number of calls in flight at once. Each
 * call that `shouldHold` picks waits until `size` picked calls are in flight
 * together, so a pool of `size` always fills on a slow machine too. Once that
 * happens, the gate stays open and later calls run straight through. A pool
 * that can never fill leaves the held calls waiting, and the test times out.
 */
export function poolProbe(
  size: number,
  git: Git,
  shouldHold: (repoPath: string, args: readonly string[]) => boolean = () => true,
) {
  let inFlight = 0;
  let heldInFlight = 0;
  let peak = 0;
  let open!: () => void;
  const full = new Promise<void>((resolve) => (open = resolve));
  const run: Git = async (repoPath, args) => {
    const held = shouldHold(repoPath, args);
    inFlight++;
    peak = Math.max(peak, inFlight);
    if (held && ++heldInFlight >= size) open();
    try {
      if (held) await full;
      return await git(repoPath, args);
    } finally {
      inFlight--;
      if (held) heldInFlight--;
    }
  };
  return { run, peak: () => peak };
}

export function eventsOfType<T extends ScanEvent['type']>(
  events: readonly ScanEvent[],
  type: T,
): Extract<ScanEvent, { type: T }>[] {
  return events.filter((event): event is Extract<ScanEvent, { type: T }> => event.type === type);
}
