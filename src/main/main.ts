import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BrowserWindow, app, dialog, ipcMain, net, protocol, session, type IpcMainInvokeEvent } from 'electron';
import { APP_NAME, configureAppIdentity } from './appIdentity';
import { registerAppIpc } from './appIpc';
import { RENDERER_URL, installWindowGuards, resolveBundlePath } from './bundle';
import { E2E_NET_LOG, e2eLogger } from './e2eLog';
import { createFolderPicker } from './ipc/folderPicker';
import { APP_SCHEME } from './network';
import { getNotesStore, getSettingsStore, initStores } from './persistence/stores';
import { lockDownSession } from './sessionLockdown';
import { openWhenStoresLoad } from './startup';
import { applyTheme } from './theme';

const RENDERER_DIR = path.join(__dirname, '../renderer');
const PRELOAD_PATH = path.join(__dirname, '../preload/preload.js');

configureAppIdentity(app);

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
    title: APP_NAME,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Chromium downloads spellcheck dictionaries from a Google CDN.
      spellcheck: false,
    },
  });

  // The `title` option only sets the starting title. Without this, every page
  // load and `document.title` change would replace it.
  window.on('page-title-updated', (event) => event.preventDefault());
  installWindowGuards(window.webContents);
  void window.loadURL(RENDERER_URL);
}

app.whenReady().then(async () => {
  // Install before any window exists so the first page load is covered too.
  const netLog = e2eLogger(process.env[E2E_NET_LOG]);
  lockDownSession(session.defaultSession, netLog && ((url) => netLog({ url })));
  serveRendererBundle();
  registerAppIpc({
    ipcMain,
    getSettingsStore,
    getNotesStore,
    showOpenDialog: createFolderPicker({
      fromWebContents: (sender) => BrowserWindow.fromWebContents(sender as IpcMainInvokeEvent['sender']),
      dialog,
    }),
  });
  await openWhenStoresLoad({
    dirs: { userDataDir: app.getPath('userData'), homeDir: os.homedir() },
    initStores,
    getTheme: () => getSettingsStore().get().theme,
    applyTheme,
    createWindow,
    showErrorBox: (title, content) => dialog.showErrorBox(title, content),
    quit: () => app.quit(),
  });
});

app.on('window-all-closed', () => {
  app.quit();
});
