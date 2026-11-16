import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openWhenStoresLoad, type StartupDeps } from '../src/main/startup';

let base: string;
let userDataDir: string;
let homeDir: string;

beforeEach(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'startup-'));
  userDataDir = path.join(base, 'userData');
  homeDir = path.join(base, 'home');
  mkdirSync(userDataDir, { recursive: true });
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
  vi.restoreAllMocks();
});

// The stores are module singletons, so each test gets a fresh module.
async function deps(): Promise<StartupDeps> {
  vi.resetModules();
  const { initStores } = await import('../src/main/persistence/stores');
  return {
    dirs: { userDataDir, homeDir },
    initStores,
    createWindow: vi.fn(),
    showErrorBox: vi.fn(),
    quit: vi.fn(),
  };
}

describe('openWhenStoresLoad', () => {
  it('opens the window once the stores load', async () => {
    const d = await deps();

    expect(await openWhenStoresLoad(d)).toBe(true);
    expect(d.createWindow).toHaveBeenCalledOnce();
    expect(d.showErrorBox).not.toHaveBeenCalled();
    expect(d.quit).not.toHaveBeenCalled();
  });

  it('logs, shows an error and quits without a window when the stores fail', async () => {
    const logError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // A folder where the file should be makes the read fail with EISDIR.
    mkdirSync(path.join(userDataDir, 'settings.json'));
    const d = await deps();

    expect(await openWhenStoresLoad(d)).toBe(false);
    expect(d.createWindow).not.toHaveBeenCalled();
    expect(d.quit).toHaveBeenCalledOnce();
    expect(d.showErrorBox).toHaveBeenCalledOnce();
    const [title, content] = vi.mocked(d.showErrorBox).mock.calls[0]!;
    expect(title).toBe('Repo Dashboard could not start');
    expect(content).toContain(userDataDir);
    expect(content).toMatch(/EISDIR/);
    expect(logError).toHaveBeenCalledOnce();
  });
});
