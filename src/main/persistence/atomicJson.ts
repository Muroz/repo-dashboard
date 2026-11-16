// Reads and writes the app's JSON files (ADR-0004 clauses 1 and 2).
// `writeJsonAtomic` writes a temp file in the same folder and then renames
// the temp file over the target, so a crash mid-save leaves either the old file or the new one, never half
// of each. rename() is atomic only within one file system, which is why the
// temp file sits next to the target rather than in os.tmpdir().

import { randomBytes } from 'node:crypto';
import * as nodeFs from 'node:fs/promises';

/** The file operations this module uses, so tests can force a failure. */
export interface JsonFs {
  open: typeof nodeFs.open;
  rename: typeof nodeFs.rename;
  unlink: typeof nodeFs.unlink;
  readFile: typeof nodeFs.readFile;
}

export const defaultJsonFs: JsonFs = {
  open: nodeFs.open,
  rename: nodeFs.rename,
  unlink: nodeFs.unlink,
  readFile: nodeFs.readFile,
};

export type ReadResult =
  | { kind: 'ok'; value: unknown }
  | { kind: 'missing' }
  /** The file did not parse and now sits at `backupPath`. */
  | { kind: 'corrupt'; backupPath: string };

/**
 * Reads and parses `file`. A file that fails to parse is renamed to
 * `<file>.corrupt-<ms timestamp>` so the next write cannot destroy what the
 * user may want to recover. Any other read error, such as `EACCES`, throws.
 */
export async function readJson(file: string, fs: JsonFs = defaultJsonFs): Promise<ReadResult> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'missing' };
    throw error;
  }
  try {
    return { kind: 'ok', value: JSON.parse(text) as unknown };
  } catch {
    return { kind: 'corrupt', backupPath: await quarantine(file, fs) };
  }
}

/** Moves a bad file aside and returns its new path. */
export async function quarantine(file: string, fs: JsonFs = defaultJsonFs): Promise<string> {
  const backupPath = `${file}.corrupt-${Date.now()}`;
  await fs.rename(file, backupPath);
  return backupPath;
}

/**
 * Replaces `file` with `data` as JSON. On any failure it removes the temp
 * file and rethrows, leaving the previous `file` untouched.
 */
export async function writeJsonAtomic(
  file: string,
  data: unknown,
  fs: JsonFs = defaultJsonFs,
): Promise<void> {
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  const text = `${JSON.stringify(data, null, 2)}\n`;
  try {
    // `wx` fails if the name exists rather than following a planted symlink.
    const handle = await fs.open(tmp, 'wx', 0o600);
    try {
      await handle.writeFile(text, 'utf8');
      // Without fsync a power cut after rename can leave an empty file.
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(tmp, file);
  } catch (error) {
    await fs.unlink(tmp).catch(() => undefined);
    throw error;
  }
}
