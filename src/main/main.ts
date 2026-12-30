import os from 'node:os';
import path from 'node:path';
import {
  BrowserWindow,
  app,
  dialog,
  ipcMain,
  protocol,
  session,
  type BrowserWindowConstructorOptions,
  type IpcMainInvokeEvent,
} from 'electron';
import { APP_NAME, configureAppIdentity } from './appIdentity';
import { registerAppIpc } from './appIpc';
import { RENDERER_URL, bundleHandler, installWindowGuards } from './bundle';
import { E2E_NET_LOG, e2eLogger, hideDockForE2e, windowOptions } from './e2eLog';
import { createFolderPicker } from './ipc/folderPicker';
import { APP_SCHEME } from './network';
import { getJobStore, getNotesStore, getSettingsStore, initStores } from './persistence/stores';
import { lockDownSession } from './sessionLockdown';
import { openWhenStoresLoad } from './startup';
import { applyTheme } from './theme';
import { IPC_CHANNELS } from '../shared/types';

const RENDERER_DIR = path.join(__dirname, '../renderer');
const PRELOAD_PATH = path.join(__dirname, '../preload/preload.js');

configureAppIdentity(app);

// Electron only accepts this before the `ready` event.
protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true } },
]);

function createWindow(): void {
  const base: BrowserWindowConstructorOptions = {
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
  };
  const window = new BrowserWindow(windowOptions(base, process.env));

  // The `title` option only sets the starting title. Without this, every page
  // load and `document.title` change would replace it.
  window.on('page-title-updated', (event) => event.preventDefault());
  window.on('swipe', (_event, direction) => {
    if (direction === 'left') window.webContents.send(IPC_CHANNELS.navigateBack);
  });
  window.on('app-command', (_event, command) => {
    if (command === 'browser-backward') window.webContents.send(IPC_CHANNELS.navigateBack);
  });
  installWindowGuards(window.webContents);
  void window.loadURL(RENDERER_URL);
}

app.whenReady().then(async () => {
  hideDockForE2e(app, process.env);
  // Install before any window exists so the first page load is covered too.
  const netLog = e2eLogger(process.env[E2E_NET_LOG]);
  lockDownSession(session.defaultSession, netLog && ((url) => netLog({ url })));
  protocol.handle(APP_SCHEME, bundleHandler(RENDERER_DIR));
  const { jobPoller } = registerAppIpc({
    ipcMain,
    getSettingsStore,
    getNotesStore,
    getJobStore,
    jobUpdateTargets: () => BrowserWindow.getAllWindows().map((window) => window.webContents),
    showOpenDialog: createFolderPicker({
      fromWebContents: (sender) => BrowserWindow.fromWebContents(sender as IpcMainInvokeEvent['sender']),
      dialog,
    }),
  });
  await openWhenStoresLoad({
    dirs: { userDataDir: app.getPath('userData'), homeDir: os.homedir() },
    initStores,
    getTheme: () => getSettingsStore().get().theme,
    getPlugins: () => getSettingsStore().get().plugins,
    applyTheme,
    startJobPoller: () => jobPoller.start(),
    createWindow,
    showErrorBox: (title, content) => dialog.showErrorBox(title, content),
    quit: () => app.quit(),
  });
});

app.on('window-all-closed', () => {
  app.quit();
});
