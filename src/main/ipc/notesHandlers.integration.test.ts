// Saving a note never touches the repo (ADR-0004 clause 3), and the note
// finds its repo again by realpath after a rescan and a relaunch. Drives a
// real git repo, the real scan, the real notes store and the real handlers.

import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IPC_CHANNELS, type NoteRecord, type NoteSaveResult, type ScanEvent } from '../../shared/types';
import { gitEnv } from '../git/runGit';
import { createNotesStore } from '../persistence/notesStore';
import { runScan } from '../scan/orchestrator';
import { createScannedRepos, type ScannedRepos } from '../scannedRepos';
import { registerNotesHandlers } from './notesHandlers';

let base: string;
let root: string;
let repo: string;
let userDataDir: string;

// The test builds this repo itself, so it may run git directly.
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env: gitEnv(), encoding: 'utf8' });

/** Every file and folder under `dir`, `.git` included, with its mtime. */
function listTree(dir: string): Map<string, number> {
  const tree = new Map<string, number>();
  const walk = (relative: string) => {
    for (const name of readdirSync(path.join(dir, relative))) {
      const child = path.join(relative, name);
      const stat = lstatSync(path.join(dir, child));
      tree.set(child, stat.mtimeMs);
      if (stat.isDirectory()) walk(child);
    }
  };
  walk('');
  return tree;
}

function snapshot() {
  return { porcelain: git('status', '--porcelain'), tree: listTree(root) };
}

async function scan(repos: ScannedRepos): Promise<ScanEvent[]> {
  const events: ScanEvent[] = [];
  await runScan({ roots: [root], skipList: [], ignorePatterns: [] }, (event) => {
    repos.observe(event);
    events.push(event);
  });
  return events;
}

async function startApp(repos: ScannedRepos) {
  const store = createNotesStore({ userDataDir });
  await store.load();
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  registerNotesHandlers({
    ipcMain: { handle: (channel, listener) => handlers.set(channel, listener) },
    getStore: () => store,
    scannedRepos: repos,
  });
  return {
    save: (realpath: string, text: string) =>
      handlers.get(IPC_CHANNELS.notesSave)!({}, { realpath, text }) as Promise<NoteSaveResult>,
    getAll: () => handlers.get(IPC_CHANNELS.notesGetAll)!({}) as NoteRecord[],
  };
}

/** Joins notes to the scan's entries by realpath, as the renderer does. */
function noteTextsByEntry(events: ScanEvent[], notes: NoteRecord[]): Map<string, string | undefined> {
  const entries = events.filter((event) => event.type === 'repoFound');
  return new Map(entries.map((entry) => [entry.id, notes.find((note) => note.realpath === entry.realpath)?.text]));
}

beforeAll(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'notes-integration-'));
  userDataDir = mkdtempSync(path.join(os.tmpdir(), 'notes-integration-userData-'));
  root = path.join(base, 'root');
  repo = path.join(root, 'app');
  mkdirSync(repo, { recursive: true });
  git('init', '-q', '-b', 'main');
  writeFileSync(path.join(repo, 'README.md'), 'hello\n');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'first');
  git('remote', 'add', 'origin', 'https://user:tok3n@github.com/acme/app.git');
  // A dirty file, so the porcelain check compares real output, not an empty string.
  writeFileSync(path.join(repo, 'untracked.txt'), 'new\n');
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
  rmSync(userDataDir, { recursive: true, force: true });
});

describe('notes on a real repo', () => {
  it('creates and edits a note without changing the repo, and finds it again after a rescan and a relaunch', async () => {
    const realpath = realpathSync(repo);
    const repos = createScannedRepos();
    const firstScan = await scan(repos);
    expect(firstScan).toContainEqual(expect.objectContaining({ type: 'repoFound', id: realpath }));

    const before = snapshot();
    expect(before.porcelain).toBe('?? untracked.txt\n');

    const app = await startApp(repos);
    await expect(app.save(realpath, 'first draft')).resolves.toMatchObject({ ok: true });
    await expect(app.save(realpath, 'first draft\nedited')).resolves.toMatchObject({ ok: true });

    const after = snapshot();
    expect(after.porcelain).toBe(before.porcelain);
    expect([...after.tree.keys()].sort()).toEqual([...before.tree.keys()].sort());
    expect(after.tree).toEqual(before.tree);
    expect(readdirSync(userDataDir)).toEqual(['notes.json']);
    expect(existsSync(path.join(repo, 'notes.json'))).toBe(false);

    const [note] = app.getAll();
    expect(app.getAll()).toHaveLength(1);
    expect(note).toMatchObject({
      realpath,
      lastKnownPath: repo,
      normalizedOriginUrl: 'github.com/acme/app',
      lastKnownRemote: 'https://github.com/acme/app.git',
      text: 'first draft\nedited',
    });

    const rescan = await scan(repos);
    expect(noteTextsByEntry(rescan, app.getAll()).get(realpath)).toBe('first draft\nedited');

    const relaunched = await startApp(createScannedRepos());
    expect(noteTextsByEntry(rescan, relaunched.getAll()).get(realpath)).toBe('first draft\nedited');
  });
});
