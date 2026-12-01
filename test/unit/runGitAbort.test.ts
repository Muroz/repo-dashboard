// `runGit` stops git when the caller's signal aborts, which is how a cancelled
// worktree details read kills its child process (ADR-0020 clause 4).

import { describe, expect, it, vi } from 'vitest';
import { GIT_ABORTED_MESSAGE, runGit, type Spawner } from '../../src/main/git/runGit';

const GIT = '/usr/bin/git';
const LOG = ['log', '-1', '--format=%s%x00%an%x00%aI'] as const;

/** A git that never exits on its own. */
function hangingGit() {
  const kill = vi.fn();
  const spawner = vi.fn<Spawner>(() => ({ kill }));
  return { kill, spawner };
}

describe('runGit with a signal', () => {
  it('kills the running child with SIGTERM and resolves as aborted', async () => {
    const { kill, spawner } = hangingGit();
    const controller = new AbortController();
    const call = runGit('/r', LOG, spawner, () => GIT, { signal: controller.signal });
    expect(spawner).toHaveBeenCalledOnce();
    controller.abort();
    await expect(call).resolves.toEqual({
      ok: false,
      error: { kind: 'aborted', message: GIT_ABORTED_MESSAGE, args: LOG, stderr: '', exitCode: null },
    });
    expect(kill).toHaveBeenCalledExactlyOnceWith('SIGTERM');
  });

  it('starts no git for a signal that has already aborted', async () => {
    const { spawner } = hangingGit();
    const result = await runGit('/r', LOG, spawner, () => GIT, { signal: AbortSignal.abort() });
    expect(result).toMatchObject({ ok: false, error: { kind: 'aborted' } });
    expect(spawner).not.toHaveBeenCalled();
  });

  it('ignores an abort after git has finished', async () => {
    const controller = new AbortController();
    const kill = vi.fn();
    const spawner: Spawner = (_file, _args, _options, callback) => {
      callback(null, 'done\n', '');
      return { kill };
    };
    await expect(runGit('/r', LOG, spawner, () => GIT, { signal: controller.signal })).resolves.toEqual({
      ok: true,
      stdout: 'done\n',
    });
    controller.abort();
    expect(kill).not.toHaveBeenCalled();
  });

  it('stops a status that is still finding its config files, before git status starts', async () => {
    const controller = new AbortController();
    const kill = vi.fn();
    const spawner = vi.fn<Spawner>(() => ({ kill }));
    const call = runGit('/r', ['status', '--porcelain=v2', '--branch'], spawner, () => GIT, { signal: controller.signal });
    await vi.waitFor(() => expect(spawner).toHaveBeenCalledOnce());
    // The first child is the `rev-parse` that finds the config files.
    expect(spawner.mock.calls[0]![1]).toContain('rev-parse');
    controller.abort();
    await expect(call).resolves.toMatchObject({ ok: false, error: { kind: 'aborted' } });
    expect(kill).toHaveBeenCalledOnce();
    expect(spawner).toHaveBeenCalledOnce();
  });
});

describe('getHeadCommit with a signal', () => {
  it('does not go on to rev-parse after an aborted log', async () => {
    vi.resetModules();
    const runGitMock = vi.fn(async (_cwd: string, args: readonly string[]) => ({
      ok: false as const,
      error: { kind: 'aborted' as const, message: GIT_ABORTED_MESSAGE, args, stderr: '', exitCode: null },
    }));
    vi.doMock('../../src/main/git/runGit', async (importOriginal) => ({
      ...(await importOriginal<typeof import('../../src/main/git/runGit')>()),
      runGit: runGitMock,
    }));
    const { getHeadCommit: fresh } = await import('../../src/main/git/commitInfo');
    const result = await fresh('/r', AbortSignal.abort());
    expect(result).toMatchObject({ ok: false, error: { kind: 'aborted' } });
    expect(runGitMock.mock.calls.map(([, args]) => args[0])).toEqual(['log']);
    vi.doUnmock('../../src/main/git/runGit');
  });
});
