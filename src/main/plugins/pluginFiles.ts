// Reads and hashes plugin files without blocking. Until the user approves a
// plugin, its files are hostile (ADR-0047 clause 18), and even after approval a
// path may become a FIFO or a device. A plain `readFile` on a FIFO waits for a
// writer forever, and one on `/dev/zero` reads gigabytes before it fails. Both
// functions here open the path with `O_NONBLOCK`, so `open` never waits on a
// FIFO, and read only when the opened handle is a regular file.
//
// This module imports only Node built-ins, so it never reaches the runner, the
// one module that spawns a plugin (ADR-0047 clause 9).

import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';

const HASH_CHUNK_BYTES = 65536;

/**
 * Opens `file` for reading and returns the handle only when it is a regular
 * file. Returns `null`, with nothing left open, when the open or the stat
 * fails or the file is a FIFO, a device, a socket or a folder.
 */
async function openRegularFile(file: string): Promise<FileHandle | null> {
  let handle: FileHandle;
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch {
    return null;
  }
  try {
    if ((await handle.stat()).isFile()) return handle;
  } catch {
    // Treated like a file that is not regular.
  }
  await closeQuietly(handle);
  return null;
}

async function closeQuietly(handle: FileHandle): Promise<void> {
  try {
    await handle.close();
  } catch {
    // Nothing more to do with a handle that won't close.
  }
}

/**
 * Reads a regular file of at most `maxBytes` bytes. Returns `'too-large'` past
 * the cap, and `null` when the file can't be opened or read or is not a
 * regular file.
 */
export async function readPluginFileCapped(file: string, maxBytes: number): Promise<Buffer | 'too-large' | null> {
  const handle = await openRegularFile(file);
  if (handle === null) return null;
  try {
    if ((await handle.stat()).size > maxBytes) return 'too-large';
    // The file may grow after the stat, so the read stops one byte past the cap.
    const buffer = Buffer.alloc(maxBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    return length > maxBytes ? 'too-large' : buffer.subarray(0, length);
  } catch {
    return null;
  } finally {
    await closeQuietly(handle);
  }
}

/**
 * The SHA-256 of a regular file in hex, read in chunks. Returns `null` when the
 * file can't be opened or read or is not a regular file.
 */
export async function hashPluginFile(file: string): Promise<string | null> {
  const handle = await openRegularFile(file);
  if (handle === null) return null;
  try {
    const hash = createHash('sha256');
    const buffer = Buffer.alloc(HASH_CHUNK_BYTES);
    let position = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    return hash.digest('hex');
  } catch {
    return null;
  } finally {
    await closeQuietly(handle);
  }
}
