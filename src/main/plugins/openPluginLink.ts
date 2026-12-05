// Opens a link from a plugin document in the user's browser. The URL is
// hostile plugin output (ADR-0049 clause 16), so main opens it only when it is
// `https:` and the user has confirmed it in a dialog that shows the URL
// exactly as the plugin wrote it, userinfo included (ADR-0049 clause 6).

import { BrowserWindow, dialog, shell, type MessageBoxOptions } from 'electron';
import type { PluginOpenLinkResult } from '../../shared/types';

export interface OpenPluginLinkDeps {
  /** Resolves to the index of the button the user picked. */
  showMessageBox(options: MessageBoxOptions): Promise<{ response: number }>;
  openExternal(url: string): Promise<void>;
}

const CANCEL = 0;
const OPEN = 1;

// A URL parser drops tabs, newlines and leading or trailing spaces, so a URL
// that holds them would open as something other than what the dialog shows.
// Bidirectional controls can make the shown text read in a different order.
const DECEPTIVE = /[\u0000-\u001f\u007f\s‎‏‪-‮⁦-⁩]/u;

export const defaultOpenPluginLinkDeps: OpenPluginLinkDeps = {
  showMessageBox(options) {
    // The user has just clicked the link, so the focused window is the one asking.
    const window = BrowserWindow.getFocusedWindow();
    return window === null ? dialog.showMessageBox(options) : dialog.showMessageBox(window, options);
  },
  openExternal: (url) => shell.openExternal(url),
};

function isHttpsUrl(value: string): boolean {
  if (DECEPTIVE.test(value)) return false;
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

export async function openPluginLink(
  rawUrl: unknown,
  deps: OpenPluginLinkDeps = defaultOpenPluginLinkDeps,
): Promise<PluginOpenLinkResult> {
  if (typeof rawUrl !== 'string' || !isHttpsUrl(rawUrl)) return { ok: false, reason: 'REFUSED' };
  const { response } = await deps.showMessageBox({
    type: 'question',
    message: `Open this link from a plugin in your browser?\n\n${rawUrl}`,
    buttons: ['Cancel', 'Open'],
    cancelId: CANCEL,
    defaultId: CANCEL,
    noLink: true,
  });
  if (response !== OPEN) return { ok: false, reason: 'CANCELLED' };
  try {
    await deps.openExternal(rawUrl);
    return { ok: true };
  } catch {
    return { ok: false, reason: 'FAILED' };
  }
}
