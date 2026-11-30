import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchFailureLine, fetchRemote } from './fetch';
import { FETCH_TIMEOUT_MESSAGE, runGit, type CredentialHelperReader, type GitError } from './runGit';

vi.mock('./runGit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./runGit')>()),
  runGit: vi.fn(),
}));

const runGitMock = vi.mocked(runGit);
const helpers: CredentialHelperReader = async () => ({ ok: true, helpers: [] });
const FETCH = ['fetch', '--quiet', '--no-recurse-submodules', 'origin'];

const failure = (error: Partial<GitError>) =>
  runGitMock.mockResolvedValueOnce({
    ok: false,
    error: { kind: 'exit', message: 'git exited with code 128', args: FETCH, stderr: '', exitCode: 128, ...error },
  });

beforeEach(() => {
  runGitMock.mockReset();
});

describe('fetchRemote', () => {
  it('runs the one allowed fetch shape for the remote, with the scan helper reader', async () => {
    runGitMock.mockResolvedValueOnce({ ok: true, stdout: '' });
    await expect(fetchRemote('/repos/a', 'origin', helpers)).resolves.toEqual({ ok: true });
    expect(runGitMock).toHaveBeenCalledWith('/repos/a', FETCH, undefined, undefined, { credentialHelpers: helpers });
  });

  it("shows git's own reason, without credentials in a URL", async () => {
    failure({
      stderr: "warning: redirecting\nfatal: unable to access 'https://user:s3cret@example.com/x.git/': 403\n",
    });
    const result = await fetchRemote('/repos/a', 'origin', helpers);
    expect(result).toMatchObject({
      ok: false,
      message: "git fetch failed: fatal: unable to access 'https://example.com/x.git/': 403",
    });
    expect(JSON.stringify(result.ok ? null : result.message)).not.toContain('s3cret');
  });

  it("falls back to runGit's message when git printed nothing", async () => {
    failure({ stderr: '' });
    await expect(fetchRemote('/repos/a', 'origin', helpers)).resolves.toMatchObject({
      ok: false,
      message: 'git fetch failed: git exited with code 128',
    });
  });

  it('shows the time limit message for a stopped fetch', async () => {
    failure({ message: FETCH_TIMEOUT_MESSAGE, exitCode: null, stderr: 'partial output\n' });
    await expect(fetchRemote('/repos/a', 'origin', helpers)).resolves.toMatchObject({
      ok: false,
      message: FETCH_TIMEOUT_MESSAGE,
      error: { kind: 'exit' },
    });
  });

  it('shows a fetch runGit refused as skipped, with its reason', async () => {
    failure({ kind: 'rejected', message: "the repo's config sets http.sslverify, which can change how git connects", exitCode: null });
    await expect(fetchRemote('/repos/a', 'origin', helpers)).resolves.toMatchObject({
      ok: false,
      message: "git fetch skipped: the repo's config sets http.sslverify, which can change how git connects",
    });
  });

  it.each(['team/fork', '-x', '..'])('skips a remote named %j without running git', async (remote) => {
    const result = await fetchRemote('/repos/a', remote, helpers);
    expect(result).toEqual({
      ok: false,
      message: `git fetch skipped: the app can't fetch a remote named ${JSON.stringify(remote)}`,
    });
    expect(runGitMock).not.toHaveBeenCalled();
  });
});

describe('fetchFailureLine', () => {
  it('picks the last fatal or error line', () => {
    expect(fetchFailureLine('error: first\nhint: try again\nfatal: second\nmore\n')).toBe('fatal: second');
  });

  it('falls back to the last line, and returns null for empty stderr', () => {
    expect(fetchFailureLine('ssh: connect to host x port 22: Connection refused\n\n')).toBe(
      'ssh: connect to host x port 22: Connection refused',
    );
    expect(fetchFailureLine(' \n')).toBeNull();
  });

  it('cuts a long line to 300 characters', () => {
    const line = fetchFailureLine(`fatal: ${'x'.repeat(400)}`)!;
    expect(line).toHaveLength(300);
    expect(line.endsWith('…')).toBe(true);
    expect(fetchFailureLine(`fatal: ${'x'.repeat(293)}`)).toHaveLength(300);
  });
});
