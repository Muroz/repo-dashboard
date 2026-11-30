import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  execFile: vi.fn(),
  exec: vi.fn(),
  execSync: vi.fn(),
  execFileSync: vi.fn(),
  spawnSync: vi.fn(),
  showItemInFolder: vi.fn(),
}));

vi.mock('node:child_process', () => ({
  spawn: mocks.spawn,
  execFile: mocks.execFile,
  exec: mocks.exec,
  execSync: mocks.execSync,
  execFileSync: mocks.execFileSync,
  spawnSync: mocks.spawnSync,
}));
vi.mock('electron', () => ({ shell: { showItemInFolder: mocks.showItemInFolder } }));

const { CODE_FALLBACK_DIRS, openInVSCode, openTerminal, resolveCodeBinary, revealInFinder } = await import('../openers');

const FOLDER = '/Users/bob/Coding/app';

/** A fake child that emits `event` on the next tick, as Node does. */
function fakeChild(event: 'spawn' | 'error', error?: NodeJS.ErrnoException) {
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  setTimeout(() => (event === 'spawn' ? child.emit('spawn') : child.emit('error', error)));
  return child;
}

const only = (...files: string[]) => ({ isExecutable: (file: string) => files.includes(file) });

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
});

describe('resolveCodeBinary', () => {
  it('takes the first PATH folder that has an executable code', () => {
    expect(resolveCodeBinary({ envPath: '/a:/b:/c', ...only('/b/code', '/c/code', '/usr/local/bin/code') })).toBe('/b/code');
  });

  it.each(CODE_FALLBACK_DIRS)('falls back to %s when code is not on PATH', (dir) => {
    expect(resolveCodeBinary({ envPath: '/usr/bin:/bin', ...only(`${dir}/code`) })).toBe(`${dir}/code`);
  });

  it('checks the fallbacks in order', () => {
    expect(resolveCodeBinary({ envPath: '', ...only('/opt/homebrew/bin/code', '/usr/local/bin/code') })).toBe(
      '/usr/local/bin/code',
    );
  });

  it('skips relative PATH entries', () => {
    const isExecutable = vi.fn((_file: string) => false);
    resolveCodeBinary({ envPath: '.:bin:/a', isExecutable });
    const checked = isExecutable.mock.calls.map(([file]) => file);
    expect(checked).toEqual(['/a/code', ...CODE_FALLBACK_DIRS.map((dir) => `${dir}/code`)]);
  });

  it('returns null when no folder has it', () => {
    expect(resolveCodeBinary({ envPath: '/a', isExecutable: () => false })).toBeNull();
  });

  it('by default accepts only an executable regular file', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'openers-'));
    try {
      const [good, plain, folder] = ['good', 'plain', 'folder'].map((name) => path.join(root, name));
      await mkdir(good!);
      await writeFile(path.join(good!, 'code'), '#!/bin/sh\n', { mode: 0o755 });
      await mkdir(plain!);
      await writeFile(path.join(plain!, 'code'), '#!/bin/sh\n', { mode: 0o644 });
      await mkdir(path.join(folder!, 'code'), { recursive: true });

      expect(resolveCodeBinary({ envPath: [plain, folder, good].join(path.delimiter) })).toBe(path.join(good!, 'code'));
      // This machine may have a real `code` in a fallback folder, so accept that or `null`, but never a file from the temp folders.
      const found = resolveCodeBinary({ envPath: [plain, folder].join(path.delimiter) });
      expect(found === null || CODE_FALLBACK_DIRS.includes(path.dirname(found))).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('openInVSCode', () => {
  it('spawns the resolved code with the path as its only argument and no shell', async () => {
    const child = fakeChild('spawn');
    mocks.spawn.mockReturnValue(child);

    await expect(openInVSCode(FOLDER, { envPath: '', ...only('/opt/homebrew/bin/code') })).resolves.toEqual({ ok: true });

    expect(mocks.spawn).toHaveBeenCalledTimes(1);
    expect(mocks.spawn).toHaveBeenCalledWith('/opt/homebrew/bin/code', [FOLDER], {
      shell: false,
      detached: true,
      stdio: 'ignore',
    });
    expect(child.unref).toHaveBeenCalled();
  });

  it('returns ENOENT without spawning when no code binary exists', async () => {
    await expect(openInVSCode(FOLDER, { envPath: '', isExecutable: () => false })).resolves.toEqual({
      ok: false,
      code: 'ENOENT',
    });
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('maps an ENOENT error event to the ENOENT result', async () => {
    mocks.spawn.mockReturnValue(fakeChild('error', Object.assign(new Error('spawn code ENOENT'), { code: 'ENOENT' })));
    await expect(openInVSCode(FOLDER, only('/usr/local/bin/code'))).resolves.toEqual({ ok: false, code: 'ENOENT' });
  });

  it('maps any other error event to FAILED', async () => {
    mocks.spawn.mockReturnValue(fakeChild('error', Object.assign(new Error('spawn code EACCES'), { code: 'EACCES' })));
    await expect(openInVSCode(FOLDER, only('/usr/local/bin/code'))).resolves.toEqual({ ok: false, code: 'FAILED' });
  });

  it('maps a synchronous spawn throw to FAILED', async () => {
    mocks.spawn.mockImplementation(() => {
      throw new TypeError('bad argument');
    });
    await expect(openInVSCode(FOLDER, only('/usr/local/bin/code'))).resolves.toEqual({ ok: false, code: 'FAILED' });
  });
});

describe('revealInFinder', () => {
  it('calls shell.showItemInFolder with the path', async () => {
    await expect(revealInFinder(FOLDER)).resolves.toEqual({ ok: true });
    expect(mocks.showItemInFolder).toHaveBeenCalledWith(FOLDER);
  });
});

describe('openTerminal', () => {
  it('runs open -a Terminal with the path through execFile', async () => {
    mocks.execFile.mockImplementation((_file, _args, callback: (error: Error | null) => void) => callback(null));
    await expect(openTerminal(FOLDER)).resolves.toEqual({ ok: true });
    expect(mocks.execFile).toHaveBeenCalledTimes(1);
    const [file, args] = mocks.execFile.mock.calls[0]!;
    expect(file).toBe('/usr/bin/open');
    expect(args).toEqual(['-a', 'Terminal', FOLDER]);
  });

  it('returns FAILED when open exits with an error', async () => {
    mocks.execFile.mockImplementation((_file, _args, callback: (error: Error | null) => void) =>
      callback(Object.assign(new Error('Unable to find application named Terminal'), { code: 1 })),
    );
    await expect(openTerminal(FOLDER)).resolves.toEqual({ ok: false, code: 'FAILED' });
  });
});

describe('no git', () => {
  it('never starts git from any opener', async () => {
    mocks.spawn.mockReturnValue(fakeChild('spawn'));
    mocks.execFile.mockImplementation((_file, _args, callback: (error: Error | null) => void) => callback(null));
    await openInVSCode(FOLDER, only('/usr/local/bin/code'));
    await revealInFinder(FOLDER);
    await openTerminal(FOLDER);

    const commands = [mocks.spawn, mocks.execFile].flatMap((mock) => mock.mock.calls.map((call) => String(call[0])));
    expect(commands).toEqual(['/usr/local/bin/code', '/usr/bin/open']);
    expect(commands.some((command) => /(^|\/)git$/.test(command))).toBe(false);
    for (const mock of [mocks.exec, mocks.execSync, mocks.execFileSync, mocks.spawnSync]) {
      expect(mock).not.toHaveBeenCalled();
    }
  });
});
