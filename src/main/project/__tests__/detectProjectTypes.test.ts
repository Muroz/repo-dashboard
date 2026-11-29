import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { detectProjectTypes } from '../detectProjectTypes';

// Wraps every fs call that can change a file, so the test can check that
// detection makes none of them. vi.hoisted lets the vi.mock factories below,
// which vitest moves to the top of the file, use it.
const { wrapWrites } = vi.hoisted(() => {
  const WRITE_APIS = [
    'writeFile',
    'appendFile',
    'open',
    'mkdir',
    'rm',
    'rmdir',
    'unlink',
    'rename',
    'copyFile',
    'truncate',
    'utimes',
    'lutimes',
    'chmod',
    'chown',
    'symlink',
    'link',
    'cp',
  ];
  function wrapWrites<T extends object>(mod: T, suffixes: readonly string[]): T {
    const wrapped: Record<string, unknown> = { ...(mod as Record<string, unknown>) };
    for (const name of WRITE_APIS) {
      for (const suffix of suffixes) {
        const original = wrapped[`${name}${suffix}`];
        if (typeof original === 'function') {
          wrapped[`${name}${suffix}`] = vi.fn(original as (...args: never[]) => unknown);
        }
      }
    }
    return wrapped as T;
  }
  return { wrapWrites };
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const wrapped = wrapWrites(actual, ['']);
  return { ...wrapped, default: wrapped };
});

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const wrapped = wrapWrites(actual, ['', 'Sync']);
  return { ...wrapped, default: wrapped };
});

let base: string;

function repo(name: string, files: string[]): string {
  const dir = path.join(base, name);
  mkdirSync(dir);
  for (const file of files) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), '');
  }
  return dir;
}

beforeAll(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-project-types-'));
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('detectProjectTypes', () => {
  it('returns [] when there are no markers', async () => {
    expect(await detectProjectTypes(repo('none', ['README.md']))).toEqual([]);
  });

  it('detects one marker', async () => {
    expect(await detectProjectTypes(repo('rust', ['Cargo.toml']))).toEqual(['Rust']);
  });

  it('detects several markers in a fixed order and reports Python once', async () => {
    const dir = repo('several', ['go.mod', 'setup.py', 'requirements.txt', 'package.json']);
    expect(await detectProjectTypes(dir)).toEqual(['Node', 'Python', 'Go']);
  });

  it('detects each Python marker on its own', async () => {
    for (const marker of ['pyproject.toml', 'setup.py', 'requirements.txt']) {
      expect(await detectProjectTypes(repo(`py-${marker}`, [marker]))).toEqual(['Python']);
    }
  });

  it('ignores markers below the repo root', async () => {
    expect(await detectProjectTypes(repo('nested', ['web/package.json', 'crates/a/Cargo.toml']))).toEqual(
      [],
    );
  });

  it('ignores a folder with a marker name', async () => {
    const dir = repo('folder-marker', []);
    mkdirSync(path.join(dir, 'package.json'));
    expect(await detectProjectTypes(dir)).toEqual([]);
  });

  it.each([
    ['a file', 'real.json'],
    ['a folder', 'real-dir'],
    ['nothing', 'gone.json'],
  ])('ignores a marker that is a symlink to %s', async (_, target) => {
    const dir = repo(`link-to-${target}`, ['real.json']);
    mkdirSync(path.join(dir, 'real-dir'));
    symlinkSync(target, path.join(dir, 'package.json'));
    expect(await detectProjectTypes(dir)).toEqual([]);
  });

  it('only stats: file and folder times stay the same and no write API runs', async () => {
    const dir = repo('untouched', ['package.json', 'Cargo.toml', 'pyproject.toml', 'go.mod']);
    const watched = [dir, ...['package.json', 'Cargo.toml', 'pyproject.toml', 'go.mod'].map((f) => path.join(dir, f))];
    const snapshot = () =>
      watched.map((file) => {
        const { mtimeMs, ctimeMs, size, mode, ino } = statSync(file);
        return { file, mtimeMs, ctimeMs, size, mode, ino };
      });
    const before = snapshot();
    vi.clearAllMocks();

    expect(await detectProjectTypes(dir)).toEqual(['Node', 'Rust', 'Python', 'Go']);

    expect(vi.isMockFunction(fsp.writeFile) && vi.isMockFunction(fs.writeFileSync)).toBe(true);
    for (const mod of [fs, fsp] as Record<string, unknown>[]) {
      for (const [name, value] of Object.entries(mod)) {
        if (vi.isMockFunction(value)) expect(value, name).not.toHaveBeenCalled();
      }
    }
    expect(snapshot()).toEqual(before);
  });
});
