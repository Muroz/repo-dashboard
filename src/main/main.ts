import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BrowserWindow, app, net, protocol, session } from 'electron';
import { RENDERER_URL, installWindowGuards, resolveBundlePath } from './bundle';
import { APP_SCHEME, installNetworkLockdown } from './network';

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

app.whenReady().then(() => {
  // Install before any window exists so the first page load is covered too.
  installNetworkLockdown(session.defaultSession);
  serveRendererBundle();
  createWindow();
});

app.on('window-all-closed', () => {
  app.quit();
});
