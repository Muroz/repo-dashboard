import type { FolderPickResult, OpenDialogOptions, SettingsHandlersDeps } from './settingsHandlers';

/** The parts of Electron's `BrowserWindow` and `dialog` the picker uses. */
export interface FolderPickerDeps<Window> {
  fromWebContents(sender: unknown): Window | null;
  dialog: {
    showOpenDialog(options: OpenDialogOptions): Promise<FolderPickResult>;
    showOpenDialog(window: Window, options: OpenDialogOptions): Promise<FolderPickResult>;
  };
}

/**
 * Builds the `showOpenDialog` that the settings and plugin handlers use.
 * Attached to the asking window, the picker opens as a sheet on macOS. With no
 * window found, it opens on its own.
 */
export function createFolderPicker<Window>(deps: FolderPickerDeps<Window>): SettingsHandlersDeps['showOpenDialog'] {
  return (event, options) => {
    const owner = deps.fromWebContents((event as { sender: unknown }).sender);
    return owner === null ? deps.dialog.showOpenDialog(options) : deps.dialog.showOpenDialog(owner, options);
  };
}
