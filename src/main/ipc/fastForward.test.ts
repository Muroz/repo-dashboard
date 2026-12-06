import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, type ProjectType, type RepoDetails, type ScanEvent } from '../../shared/types';
import type { GitResult } from '../git/runGit';
import { createScannedRepos } from '../scannedRepos';
import { FAST_FORWARD_MESSAGES, handleFastForward, registerFastForwardIpc, type FastForwardDeps } from './fastForward';

const TOPLEVEL = ['rev-parse', '--show-toplevel'];
const STATUS = ['status', '--porcelain=v2', '--branch'];
const GIT_DIRS = ['rev-parse', '--git-dir', '--git-common-dir'];
const MERGE = ['merge', '--ff-only', '--quiet', '@{upstream}'];

const ONLY_BEHIND = '# branch.oid 1234567\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +0 -2\n';

const ok = (stdout: string): GitResult => ({ ok: true, stdout });
const exit = (args: readonly string[], stderr: string): GitResult => ({
  ok: false,
  error: { kind: 'exit', message: 'git exited with code 128', args, stderr, exitCode: 128 },
});

const FRESH: RepoDetails = {
  head: { kind: 'branch', name: 'main' },
  changes: { staged: 0, modified: 0, untracked: 0 },
  upstream: { name: 'origin/main', ahead: 0, behind: 0 },
  lastCommit: null,
  remoteUrl: null,
  webPageUrl: null,
  normalizedRemoteUrl: null,
  worktrees: [],
  projectTypes: [],
};

let repo: string;
let gitDir: string;

beforeEach(() => {
  // The scan hands the handler a realpath, and macOS's tmpdir is a symlink.
  repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'ff-handler-')));
  gitDir = path.join(repo, '.git');
  mkdirSync(gitDir);
  writeFileSync(path.join(gitDir, 'config'), '[core]\n\tbare = false\n');
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

interface Setup {
  allow?: boolean;
  status?: string;
  answers?: Partial<Record<'toplevel' | 'status' | 'rev-parse' | 'merge', GitResult>>;
  /** The path the scan recorded for the repo. Defaults to `repo`. */
  scanned?: string;
  /** When set, the scan sends `repoDetails` with these project types. */
  projectTypes?: ProjectType[];
}

function setup({ allow = true, status = ONLY_BEHIND, answers = {}, scanned = repo, projectTypes }: Setup = {}) {
  const scannedRepos = createScannedRepos();
  const events: ScanEvent[] = [
    { type: 'scanStarted', roots: [path.dirname(scanned)] },
    { type: 'repoFound', id: scanned, name: 'app', path: scanned, realpath: scanned, displayPath: scanned, maybeWorktree: false },
    ...(projectTypes === undefined
      ? []
      : [{ type: 'repoDetails' as const, scanId: 1, id: scanned, details: { ...FRESH, projectTypes } }]),
    { type: 'scanFinished' },
  ];
  for (const event of events) scannedRepos.observe(event);
  const runGit = vi.fn(async (_repoPath: string, args: readonly string[]): Promise<GitResult> => {
    const isToplevel = args[1] === '--show-toplevel';
    const answer = answers[(isToplevel ? 'toplevel' : args[0]) as keyof typeof answers];
    if (answer) return answer;
    if (isToplevel) return ok(`${repo}\n`);
    if (args[0] === 'status') return ok(status);
    if (args[0] === 'rev-parse') return ok(`${gitDir}\n${gitDir}\n`);
    if (args[0] === 'merge') return ok('');
    throw new Error(`unexpected git ${args.join(' ')}`);
  });
  const readDetails = vi.fn(async (_repoPath: string, _projectTypes: readonly ProjectType[]) => FRESH);
  const deps: FastForwardDeps = { scannedRepos, getSettings: () => ({ allowFastForward: allow }), runGit, readDetails };
  const commands = () => runGit.mock.calls.map(([, args]) => [...args]);
  return { deps, runGit, readDetails, scannedRepos, commands };
}

describe('handleFastForward', () => {
  it('re-reads the work tree, status and the config, merges with the one allowed shape, then reloads the details', async () => {
    const t = setup();
    await expect(handleFastForward(t.deps, { realpath: repo })).resolves.toEqual({ ok: true, details: FRESH });
    expect(t.commands()).toEqual([TOPLEVEL, STATUS, GIT_DIRS, MERGE]);
    expect(t.runGit.mock.calls.every(([repoPath]) => repoPath === repo)).toBe(true);
    expect(t.readDetails).toHaveBeenCalledWith(repo, []);
  });

  it('reloads the details with the project types the scan detected, since only the walk lists the top folder', async () => {
    const t = setup({ projectTypes: ['ruby', 'dotnet'] });
    await expect(handleFastForward(t.deps, { realpath: repo })).resolves.toMatchObject({ ok: true });
    expect(t.readDetails).toHaveBeenCalledWith(repo, ['ruby', 'dotnet']);
  });

  it('merges when git prints the work tree through a symlink to the scanned folder', async () => {
    const link = `${repo}-link`;
    symlinkSync(repo, link);
    try {
      const t = setup({ answers: { toplevel: ok(`${link}\n`) } });
      await expect(handleFastForward(t.deps, { realpath: repo })).resolves.toMatchObject({ ok: true });
      expect(t.commands()).toContainEqual(MERGE);
    } finally {
      rmSync(link);
    }
  });

  it("merges when the scanned path is a symlink to the folder git prints, since both sides go through realpath", async () => {
    const link = `${repo}-link`;
    symlinkSync(repo, link);
    try {
      const t = setup({ scanned: link });
      await expect(handleFastForward(t.deps, { realpath: link })).resolves.toMatchObject({ ok: true });
      expect(t.commands()).toContainEqual(MERGE);
    } finally {
      rmSync(link);
    }
  });

  it('merges with untracked files present', async () => {
    const t = setup({ status: `${ONLY_BEHIND}? notes.txt\n` });
    await expect(handleFastForward(t.deps, { realpath: repo })).resolves.toMatchObject({ ok: true });
    expect(t.commands()).toContainEqual(MERGE);
  });

  describe('refuses without merging', () => {
    it.each([
      { name: 'no request', request: undefined },
      { name: 'a request that is not an object', request: () => repo },
      { name: 'a realpath that is not a string', request: () => ({ realpath: 42 }) },
      { name: 'a path the scan never found', request: () => ({ realpath: path.join(repo, 'other') }) },
      { name: 'a relative path', request: () => ({ realpath: path.basename(repo) }) },
    ])('$name: UNKNOWN_REPO, with no git at all', async ({ request }) => {
      const t = setup();
      await expect(handleFastForward(t.deps, request?.())).resolves.toEqual({
        ok: false,
        code: 'UNKNOWN_REPO',
        message: FAST_FORWARD_MESSAGES.UNKNOWN_REPO,
      });
      expect(t.runGit).not.toHaveBeenCalled();
    });

    it('a linked worktree the scan grouped under its main repo: UNKNOWN_REPO', async () => {
      const t = setup();
      const worktree = path.join(repo, 'wt');
      for (const event of [
        { type: 'scanStarted', roots: [repo] },
        { type: 'repoFound', id: repo, name: 'app', path: repo, realpath: repo, displayPath: repo, maybeWorktree: false },
        { type: 'repoFound', id: worktree, name: 'wt', path: worktree, realpath: worktree, displayPath: worktree, maybeWorktree: true },
        { type: 'repoGrouped', id: worktree, mainId: repo },
        { type: 'scanFinished' },
      ] satisfies ScanEvent[]) {
        t.scannedRepos.observe(event);
      }
      await expect(handleFastForward(t.deps, { realpath: worktree })).resolves.toMatchObject({ code: 'UNKNOWN_REPO' });
      expect(t.runGit).not.toHaveBeenCalled();
    });

    it('the setting is off: DISABLED, with no git at all', async () => {
      const t = setup({ allow: false });
      await expect(handleFastForward(t.deps, { realpath: repo })).resolves.toEqual({
        ok: false,
        code: 'DISABLED',
        message: FAST_FORWARD_MESSAGES.DISABLED,
      });
      expect(t.runGit).not.toHaveBeenCalled();
    });

    it.each([
      { name: 'HEAD is now detached', status: '# branch.oid 1234567\n# branch.head (detached)\n' },
      { name: 'the branch has no upstream', status: '# branch.oid 1234567\n# branch.head main\n' },
      {
        name: 'the upstream is gone',
        status: '# branch.oid 1234567\n# branch.head main\n# branch.upstream origin/main\n',
      },
      { name: 'the branch is now ahead too', status: ONLY_BEHIND.replace('+0 -2', '+1 -2') },
      { name: 'the branch is up to date', status: ONLY_BEHIND.replace('+0 -2', '+0 -0') },
      { name: 'a file is now staged', status: `${ONLY_BEHIND}1 M. N... 100644 100644 100644 a b x.txt\n` },
      { name: 'a file is now modified', status: `${ONLY_BEHIND}1 .M N... 100644 100644 100644 a b x.txt\n` },
      { name: 'a file is unmerged', status: `${ONLY_BEHIND}u UU N... 100644 100644 100644 100644 a b c x.txt\n` },
    ])('$name: NOT_ELIGIBLE', async ({ status }) => {
      const t = setup({ status });
      await expect(handleFastForward(t.deps, { realpath: repo })).resolves.toEqual({
        ok: false,
        code: 'NOT_ELIGIBLE',
        message: FAST_FORWARD_MESSAGES.NOT_ELIGIBLE,
      });
      expect(t.commands()).toEqual([TOPLEVEL, STATUS]);
    });

    it.each([
      { name: 'another folder', printed: () => os.tmpdir() },
      { name: 'a folder inside the scanned one', printed: () => gitDir },
      {
        name: 'a subfolder of the work tree',
        printed: () => {
          mkdirSync(path.join(repo, 'src'));
          return path.join(repo, 'src');
        },
      },
      { name: 'the parent folder', printed: () => path.dirname(repo) },
      {
        name: 'a folder whose name is the repo plus a trailing space',
        printed: () => {
          mkdirSync(`${repo} `);
          return `${repo} `;
        },
      },
      { name: 'a missing folder', printed: () => path.join(repo, 'gone') },
      { name: 'a relative path', printed: () => '.' },
      { name: 'nothing', printed: () => '' },
    ])('git puts the work tree at $name: WORK_TREE, naming it, before reading status', async ({ printed }) => {
      const folder = printed();
      try {
        const t = setup({ answers: { toplevel: ok(`${folder}\n`) } });
        await expect(handleFastForward(t.deps, { realpath: repo })).resolves.toEqual({
          ok: false,
          code: 'WORK_TREE',
          message: `${FAST_FORWARD_MESSAGES.WORK_TREE} ${folder}`,
          folder,
        });
        expect(t.commands()).toEqual([TOPLEVEL]);
      } finally {
        rmSync(`${repo} `, { recursive: true, force: true });
      }
    });

    it('the scanned folder is gone when Update is clicked: FAILED, with no git at all', async () => {
      const t = setup();
      rmSync(repo, { recursive: true, force: true });
      await expect(handleFastForward(t.deps, { realpath: repo })).resolves.toEqual({
        ok: false,
        code: 'FAILED',
        message: FAST_FORWARD_MESSAGES.GONE,
      });
      expect(t.runGit).not.toHaveBeenCalled();
    });

    it("the work tree lookup fails: FAILED with git's message", async () => {
      const t = setup({ answers: { toplevel: exit(TOPLEVEL, 'fatal: this operation must be run in a work tree\n') } });
      await expect(handleFastForward(t.deps, { realpath: repo })).resolves.toEqual({
        ok: false,
        code: 'FAILED',
        message: 'fatal: this operation must be run in a work tree',
      });
      expect(t.commands()).toEqual([TOPLEVEL]);
    });

    it.each([
      { file: 'config', text: '[lfs]\n\tstandalonetransferagent = x\n', key: 'lfs.standalonetransferagent' },
      { file: 'config', text: '[remote "origin"]\n\tlfsurl = https://e\n', key: 'remote.origin.lfsurl' },
      { file: 'config', text: '[core]\n\tsshCommand = /evil\n', key: 'core.sshcommand' },
      { file: 'config', text: '[credential]\n\thelper = /evil\n', key: 'credential.helper' },
      { file: 'config', text: '[http]\n\tproxy = http://p\n', key: 'http.proxy' },
      { file: 'config.worktree', text: '[lfs]\n\turl = https://e\n', key: 'lfs.url' },
    ])('the $file sets $key: CONFIG_KEY, naming it', async ({ file, text, key }) => {
      writeFileSync(path.join(gitDir, file), text);
      const t = setup();
      await expect(handleFastForward(t.deps, { realpath: repo })).resolves.toEqual({
        ok: false,
        code: 'CONFIG_KEY',
        message: `${FAST_FORWARD_MESSAGES.CONFIG_KEY} ${key}`,
      });
      expect(t.commands()).toEqual([TOPLEVEL, STATUS, GIT_DIRS]);
    });

    it('the repo defines its own filter driver: FILTERS, saying why', async () => {
      writeFileSync(path.join(gitDir, 'config'), '[include]\n\tpath = more.cfg\n');
      writeFileSync(path.join(gitDir, 'more.cfg'), '[filter "lfs"]\n\tsmudge = git-lfs smudge %f\n');
      const t = setup();
      const result = await handleFastForward(t.deps, { realpath: repo });
      expect(result).toEqual({ ok: false, code: 'FILTERS', message: FAST_FORWARD_MESSAGES.FILTERS });
      expect(FAST_FORWARD_MESSAGES.FILTERS).toMatch(/filter driver/);
      expect(t.commands()).toEqual([TOPLEVEL, STATUS, GIT_DIRS]);
    });

    it('a filter in config.worktree counts too', async () => {
      writeFileSync(path.join(gitDir, 'config.worktree'), '[filter "x"]\n\tclean = cat\n');
      const t = setup();
      await expect(handleFastForward(t.deps, { realpath: repo })).resolves.toMatchObject({ code: 'FILTERS' });
      expect(t.commands()).not.toContainEqual(MERGE);
    });

    it("status fails: FAILED with git's message", async () => {
      const t = setup({ answers: { status: exit(STATUS, 'fatal: not a git repository\n') } });
      await expect(handleFastForward(t.deps, { realpath: repo })).resolves.toEqual({
        ok: false,
        code: 'FAILED',
        message: 'fatal: not a git repository',
      });
      expect(t.commands()).toEqual([TOPLEVEL, STATUS]);
    });

    it('the filter lookup fails: FAILED', async () => {
      const t = setup({ answers: { 'rev-parse': exit(GIT_DIRS, '') } });
      await expect(handleFastForward(t.deps, { realpath: repo })).resolves.toEqual({
        ok: false,
        code: 'FAILED',
        message: 'git exited with code 128',
      });
      expect(t.commands()).toEqual([TOPLEVEL, STATUS, GIT_DIRS]);
    });
  });

  it("returns git's message when the merge fails, and reads nothing again", async () => {
    const stderr =
      'error: The following untracked working tree files would be overwritten by merge:\n\tnew.txt\nAborting\n';
    const t = setup({ answers: { merge: exit(MERGE, stderr) } });
    await expect(handleFastForward(t.deps, { realpath: repo })).resolves.toEqual({
      ok: false,
      code: 'FAILED',
      message: stderr.trim(),
    });
    expect(t.readDetails).not.toHaveBeenCalled();
  });

  it('says the update ran when the details cannot be read again', async () => {
    const t = setup();
    t.readDetails.mockRejectedValueOnce(new Error('git log failed'));
    await expect(handleFastForward(t.deps, { realpath: repo })).resolves.toEqual({
      ok: false,
      code: 'FAILED',
      message: 'Updated, but could not read the repo again: git log failed',
    });
  });

  it('registers on repo:fastForward and passes the request through', async () => {
    const t = setup({ allow: false });
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    registerFastForwardIpc({ ...t.deps, ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) } });
    expect([...handlers.keys()]).toEqual([IPC_CHANNELS.repoFastForward]);
    await expect(handlers.get('repo:fastForward')!({}, { realpath: repo })).resolves.toMatchObject({
      code: 'DISABLED',
    });
  });
});
