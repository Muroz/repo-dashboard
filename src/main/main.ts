import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BrowserWindow, app, dialog, ipcMain, net, protocol, session, type IpcMainInvokeEvent } from 'electron';
import { RENDERER_URL, installWindowGuards, resolveBundlePath } from './bundle';
import { createFolderPicker } from './ipc/folderPicker';
import { registerNotesHandlers } from './ipc/notesHandlers';
import { registerSettingsHandlers } from './ipc/settingsHandlers';
import { APP_SCHEME, installNetworkLockdown } from './network';
import { registerOpenIpc } from './openIpc';
import { registerSettingsIpc } from './persistence/settingsIpc';
import { getNotesStore, getSettingsStore, initStores } from './persistence/stores';
import { registerScanIpc } from './scan/ipc';
import { createScanIndexes } from './scanIndexes';
import { openWhenStoresLoad } from './startup';

const RENDERER_DIR = path.join(__dirname, '../renderer');
const PRELOAD_PATH = path.join(__dirname, '../preload/preload.js');

// Electron only accepts this before the `ready` event.
protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true } },
]);

function serveRendererBundle(): void {
  protocol.handle(APP_SCHEME, (request) => {
    const filePath = resolveBundlePath(request.url, RENDERER_DIR);
    if (filePath === null) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(filePath).toString());
  });
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Chromium downloads spellcheck dictionaries from a Google CDN.
      spellcheck: false,
    },
  });

  installWindowGuards(window.webContents);
  void window.loadURL(RENDERER_URL);
}

app.whenReady().then(async () => {
  // Install before any window exists so the first page load is covered too.
  installNetworkLockdown(session.defaultSession);
  serveRendererBundle();
  // The handler reads settings only when a request arrives, and the renderer
  // can only send one after the stores load and the window opens.
  const { knownPaths, scannedRepos, onScanEvent } = createScanIndexes();
  registerScanIpc({ ipcMain, getSettings: () => getSettingsStore().get(), onScanEvent });
  registerSettingsIpc({ ipcMain, getStore: getSettingsStore });
  registerSettingsHandlers({
    ipcMain,
    getStore: getSettingsStore,
    showOpenDialog: createFolderPicker({
      fromWebContents: (sender) => BrowserWindow.fromWebContents(sender as IpcMainInvokeEvent['sender']),
      dialog,
    }),
  });
  registerOpenIpc({ ipcMain, knownPaths });
  registerNotesHandlers({ ipcMain, getStore: getNotesStore, scannedRepos });
  await openWhenStoresLoad({
    dirs: { userDataDir: app.getPath('userData'), homeDir: os.homedir() },
    initStores,
    createWindow,
    showErrorBox: (title, content) => dialog.showErrorBox(title, content),
    quit: () => app.quit(),
  });
});

app.on('window-all-closed', () => {
  app.quit();
});
