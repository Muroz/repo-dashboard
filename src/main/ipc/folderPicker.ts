import type { FolderPickResult, SettingsHandlersDeps } from './settingsHandlers';

type DialogOptions = { properties: ['openDirectory'] };

/** The parts of Electron's `BrowserWindow` and `dialog` the picker uses. */
export interface FolderPickerDeps<Window> {
  fromWebContents(sender: unknown): Window | null;
  dialog: {
    showOpenDialog(options: DialogOptions): Promise<FolderPickResult>;
    showOpenDialog(window: Window, options: DialogOptions): Promise<FolderPickResult>;
  };
}

/**
 * Builds `showOpenDialog` for `registerSettingsHandlers`. Attached to the
 * asking window, the picker opens as a sheet on macOS. With no window found,
 * it opens on its own.
 */
export function createFolderPicker<Window>(deps: FolderPickerDeps<Window>): SettingsHandlersDeps['showOpenDialog'] {
  return (event, options) => {
    const owner = deps.fromWebContents((event as { sender: unknown }).sender);
    return owner === null ? deps.dialog.showOpenDialog(options) : deps.dialog.showOpenDialog(owner, options);
  };
}
