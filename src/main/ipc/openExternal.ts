// Wires `notes:openExternal`, which opens a link from a note in the user's
// default browser or mail app. The app itself sends no request (ADR-0002
// clause 2); the user's own app does, after the user clicks.

import { shell } from 'electron';
import { allowedExternalUrl } from '../../shared/externalUrl';
import { IPC_CHANNELS, type OpenLinkResult } from '../../shared/types';

export interface OpenExternalIpcDeps {
  ipcMain: { handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): unknown };
  openExternal?: (url: string) => Promise<void>;
}

export function registerOpenExternalIpc(deps: OpenExternalIpcDeps): void {
  const openExternal = deps.openExternal ?? ((url: string) => shell.openExternal(url));
  deps.ipcMain.handle(IPC_CHANNELS.notesOpenExternal, async (_event, href): Promise<OpenLinkResult> => {
    // The renderer checked already, but a compromised renderer could send a
    // `file:` URL or a custom scheme that starts another app.
    const url = allowedExternalUrl(href);
    if (url === null) return { ok: false, code: 'REFUSED' };
    try {
      await openExternal(url);
      return { ok: true };
    } catch {
      return { ok: false, code: 'FAILED' };
    }
  });
}
