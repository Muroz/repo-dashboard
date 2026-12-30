// Loads the real main entry against a fake Electron to check how it names the
// app, where it points userData and how it opens the window.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => {
  const log: string[] = [];
  let resolveReady!: () => void;
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });
  const windows: Array<Record<string, unknown>> = [];
  const windowListeners = new Map<string, (event: { preventDefault(): void }, arg: string) => void>();
  const sent: unknown[][] = [];
  let userData: string | undefined;
  return {
    log,
    ready,
    resolveReady: () => resolveReady(),
    windows,
    windowListeners,
    sent,
    setUserData: (v: string) => (userData = v),
    userData: () => userData,
  };
});

const APP_DATA = '/fake/Library/Application Support';

vi.mock('electron', () => {
  class BrowserWindow {
    static fromWebContents = vi.fn();
    webContents = { setWindowOpenHandler: vi.fn(), on: vi.fn(), send: (...args: unknown[]) => fake.sent.push(args) };
    constructor(options: Record<string, unknown>) {
      fake.log.push('BrowserWindow');
      fake.windows.push(options);
    }
    loadURL = vi.fn(() => Promise.resolve());
    on(name: string, listener: (event: { preventDefault(): void }, arg: string) => void) {
      fake.log.push(`window.on:${name}`);
      fake.windowListeners.set(name, listener);
      return this;
    }
    once(name: string) {
      fake.log.push(`window.once:${name}`);
      return this;
    }
    show() {
      fake.log.push('window.show');
    }
  }
  return {
    BrowserWindow,
    nativeTheme: {
      set themeSource(value: string) {
        fake.log.push(`themeSource:${value}`);
      },
    },
    app: {
      getPath: (name: string) => {
        if (name === 'appData') return APP_DATA;
        if (name === 'userData') return fake.userData() ?? path.join(APP_DATA, 'Repo Dashboard');
        throw new Error(`unexpected getPath(${name})`);
      },
      setPath: (name: string, value: string) => {
        fake.log.push(`setPath:${name}`);
        fake.setUserData(value);
      },
      setName: (name: string) => fake.log.push(`setName:${name}`),
      commandLine: { hasSwitch: () => false },
      whenReady: () => {
        fake.log.push('whenReady');
        return fake.ready.then(() => fake.log.push('ready'));
      },
      on: vi.fn(),
      quit: vi.fn(),
    },
    dialog: { showErrorBox: vi.fn(), showOpenDialog: vi.fn() },
    ipcMain: { handle: vi.fn(), on: vi.fn() },
    net: { fetch: vi.fn() },
    protocol: { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() },
    session: { defaultSession: {} },
    shell: { openExternal: vi.fn(), openPath: vi.fn() },
  };
});

const initStores = vi.hoisted(() => vi.fn((_dirs: { userDataDir: string }) => Promise.resolve()));
vi.mock('../src/main/persistence/stores', () => ({
  initStores,
  getSettingsStore: () => ({
    get: () => ({
      theme: 'dark',
      plugins: [{ path: '/plugins/size', kind: 'executable', enabled: true, approvedHashes: { command: 'c' }, protocolVersion: 1 }],
    }),
  }),
  getNotesStore: vi.fn(),
  getJobStore: vi.fn(),
}));
const ensureShellEnv = vi.hoisted(() => vi.fn(() => Promise.resolve({})));
vi.mock('../src/main/plugins/shellEnv', () => ({ ensureShellEnv }));
vi.mock('../src/main/sessionLockdown', () => ({ lockDownSession: vi.fn() }));
const jobPoller = vi.hoisted(() => ({ start: vi.fn(() => Promise.resolve()) }));
vi.mock('../src/main/appIpc', () => ({ registerAppIpc: vi.fn(() => ({ jobPoller })) }));

describe('main entry', () => {
  it('names the app and pins userData before ready, then opens a titled window', async () => {
    await import('../src/main/main');

    // Nothing after `ready` has run yet.
    expect(fake.log).toEqual(['setPath:userData', 'setName:Repo Dashboard', 'whenReady']);

    fake.resolveReady();
    await vi.waitFor(() => expect(fake.windows).toHaveLength(1));

    expect(fake.windows[0]).toMatchObject({ title: 'Repo Dashboard' });
    // The stores load from the folder they used before the rename.
    expect(initStores).toHaveBeenCalledOnce();
    expect(initStores.mock.calls[0]![0].userDataDir).toBe(path.join(APP_DATA, 'repo-dashboard'));
    // The stored settings hold an enabled plugin, so launch reads the login
    // shell environment (ADR-0047 clause 12).
    expect(ensureShellEnv).toHaveBeenCalledOnce();
    // It is also an approved version 1 plugin, so launch starts the job poller
    // that `registerAppIpc` built (ADR-0057 clause 7).
    expect(jobPoller.start).toHaveBeenCalledOnce();

    // ADR-0017 clause 9: the saved theme is set once, before the window
    // exists, so before any show or ready-to-show handling.
    const afterReady = fake.log.slice(fake.log.indexOf('ready'));
    expect(afterReady.filter((entry) => entry.startsWith('themeSource:'))).toEqual(['themeSource:dark']);
    const themeAt = afterReady.indexOf('themeSource:dark');
    const windowAt = afterReady.indexOf('BrowserWindow');
    expect(themeAt).toBeGreaterThan(0);
    expect(themeAt).toBeLessThan(windowAt);
    for (const entry of ['window.show', 'window.on:ready-to-show', 'window.once:ready-to-show', 'window.on:show']) {
      const at = afterReady.indexOf(entry);
      if (at !== -1) expect(at).toBeGreaterThan(themeAt);
    }
  });

  // Runs after the test above has opened the window.
  it.each(['Repo Dashboard', 'Electron', '', 'app://bundle/index.html', 'A title set by document.title'])(
    'keeps the window title when the page reports %j',
    (title) => {
      const listener = fake.windowListeners.get('page-title-updated');
      expect(listener).toBeDefined();
      const event = { preventDefault: vi.fn() };
      listener!(event, title);
      expect(event.preventDefault).toHaveBeenCalledOnce();
    },
  );

  // Needs the window the first test opened, because it reads the listeners
  // main registered on it. The channel name is spelled out so a rename in
  // main or the preload alone fails here.
  it.each([
    { event: 'swipe', arg: 'left', sends: 1 },
    { event: 'swipe', arg: 'right', sends: 0 },
    { event: 'swipe', arg: 'up', sends: 0 },
    { event: 'swipe', arg: 'down', sends: 0 },
    { event: 'app-command', arg: 'browser-backward', sends: 1 },
    { event: 'app-command', arg: 'browser-forward', sends: 0 },
    { event: 'app-command', arg: 'media-play-pause', sends: 0 },
  ])('sends $sends navigate:back message for $event $arg', ({ event, arg, sends }) => {
    const listener = fake.windowListeners.get(event);
    expect(listener).toBeDefined();
    fake.sent.length = 0;
    listener!({ preventDefault: vi.fn() }, arg);
    expect(fake.sent).toEqual(Array.from({ length: sends }, () => ['navigate:back']));
  });
});

describe('renderer page', () => {
  it('titles itself Repo Dashboard, so the first load matches the window', () => {
    const html = readFileSync(path.resolve('src/renderer/index.html'), 'utf8');
    expect(html).toMatch(/<title>Repo Dashboard<\/title>/);
  });
});
