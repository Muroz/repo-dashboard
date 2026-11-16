// The app-wide store instances. `main.ts` calls `initStores` once after
// Electron's `ready` event, because `app.getPath('userData')` is only final
// by then. Later main-process code reads the stores through the getters.

import { createNotesStore, type NotesStore } from './notesStore';
import type { StoreDirs } from './paths';
import { createSettingsStore, type SettingsStore } from './settingsStore';

let settingsStore: SettingsStore | null = null;
let notesStore: NotesStore | null = null;

export async function initStores(dirs: StoreDirs): Promise<void> {
  if (settingsStore !== null) throw new Error('Stores already initialised');
  const settings = createSettingsStore(dirs);
  const notes = createNotesStore(dirs);
  const [settingsLoad, notesLoad] = await Promise.all([settings.load(), notes.load()]);
  for (const backupPath of [settingsLoad.backupPath, notesLoad.backupPath]) {
    if (backupPath) console.warn(`Moved an unreadable file aside to ${backupPath}`);
  }
  settingsStore = settings;
  notesStore = notes;
}

export function getSettingsStore(): SettingsStore {
  if (settingsStore === null) throw new Error('Stores not initialised');
  return settingsStore;
}

export function getNotesStore(): NotesStore {
  if (notesStore === null) throw new Error('Stores not initialised');
  return notesStore;
}
