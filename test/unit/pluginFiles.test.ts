import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hashPluginFile, readPluginFileCapped } from '../../src/main/plugins/pluginFiles';

// A blocking read of a FIFO or /dev/zero never settles, so each row that
// reads one gets a short timeout and fails instead of hanging the suite.
const NO_HANG_MS = 2000;

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'repo-dashboard-plugin-files-'));
  dirs.push(dir);
  return dir;
}

function fifo(): string {
  const file = path.join(tempDir(), 'pipe');
  execFileSync('mkfifo', [file]);
  return file;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('readPluginFileCapped', () => {
  it('returns the bytes of a regular file', async () => {
    const file = path.join(tempDir(), 'a.json');
    writeFileSync(file, '{"a":1}');
    await expect(readPluginFileCapped(file, 1024)).resolves.toEqual(Buffer.from('{"a":1}'));
  });

  it('returns the bytes of a file exactly at the cap, and too-large for one byte more', async () => {
    const file = path.join(tempDir(), 'a.json');
    writeFileSync(file, 'x'.repeat(16));
    await expect(readPluginFileCapped(file, 16)).resolves.toEqual(Buffer.from('x'.repeat(16)));
    writeFileSync(file, 'x'.repeat(17));
    await expect(readPluginFileCapped(file, 16)).resolves.toBe('too-large');
  });

  it('returns null for a FIFO without waiting for a writer', { timeout: NO_HANG_MS }, async () => {
    await expect(readPluginFileCapped(fifo(), 1024)).resolves.toBeNull();
  });

  it('returns null for /dev/zero', { timeout: NO_HANG_MS }, async () => {
    await expect(readPluginFileCapped('/dev/zero', 1024)).resolves.toBeNull();
  });

  it('returns null for a missing file and for a folder', async () => {
    const dir = tempDir();
    await expect(readPluginFileCapped(path.join(dir, 'gone'), 1024)).resolves.toBeNull();
    await expect(readPluginFileCapped(dir, 1024)).resolves.toBeNull();
  });
});

describe('hashPluginFile', () => {
  it('returns the SHA-256 of a regular file in hex', async () => {
    const file = path.join(tempDir(), 'plugin');
    // Larger than one read chunk, so the hash covers several reads.
    const bytes = Buffer.alloc(200_000, 7);
    writeFileSync(file, bytes);
    await expect(hashPluginFile(file)).resolves.toBe(createHash('sha256').update(bytes).digest('hex'));
  });

  it('hashes an empty file', async () => {
    const file = path.join(tempDir(), 'empty');
    writeFileSync(file, '');
    await expect(hashPluginFile(file)).resolves.toBe(createHash('sha256').digest('hex'));
  });

  it('returns null for a FIFO without waiting for a writer', { timeout: NO_HANG_MS }, async () => {
    await expect(hashPluginFile(fifo())).resolves.toBeNull();
  });

  it('returns null for /dev/zero', { timeout: NO_HANG_MS }, async () => {
    await expect(hashPluginFile('/dev/zero')).resolves.toBeNull();
  });

  it('returns null for a missing file and for a folder', async () => {
    const dir = tempDir();
    await expect(hashPluginFile(path.join(dir, 'gone'))).resolves.toBeNull();
    await expect(hashPluginFile(dir)).resolves.toBeNull();
  });
});
