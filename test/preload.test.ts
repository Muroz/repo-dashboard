import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListPrefs, RepoDashboardApi } from '../src/shared/types';

const electron = vi.hoisted(() => ({
  invoke: vi.fn(),
  exposeInMainWorld: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcRenderer: { invoke: electron.invoke, send: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
  contextBridge: { exposeInMainWorld: electron.exposeInMainWorld },
}));

let api: RepoDashboardApi;

beforeAll(async () => {
  await import('../src/preload/preload');
  const [name, exposed] = electron.exposeInMainWorld.mock.calls[0] as [string, RepoDashboardApi];
  expect(name).toBe('repoDashboard');
  api = exposed;
});

beforeEach(() => {
  electron.invoke.mockReset();
});

describe('preload list prefs bridge', () => {
  const saved: ListPrefs = { sort: 'lastCommit', filter: 'changes' };

  // The channel names are written out so a renamed constant on one side only fails here.
  it.each([
    { method: 'getListPrefs', call: () => api.getListPrefs(), args: ['settings:get'] },
    {
      method: 'updateListPrefs with sort',
      call: () => api.updateListPrefs({ sort: 'lastCommit' }),
      args: ['settings:update', { sort: 'lastCommit' }],
    },
    {
      method: 'updateListPrefs with filter',
      call: () => api.updateListPrefs({ filter: 'changes' }),
      args: ['settings:update', { filter: 'changes' }],
    },
  ])('$method invokes $args.0 and returns what main resolves', async ({ call, args }) => {
    electron.invoke.mockResolvedValueOnce(saved);
    await expect(call()).resolves.toEqual(saved);
    expect(electron.invoke).toHaveBeenCalledTimes(1);
    expect(electron.invoke).toHaveBeenCalledWith(...args);
  });
});

describe('preload open bridge', () => {
  it.each([
    { method: 'openInVSCode', call: () => api.openInVSCode('/code/app'), channel: 'open:vscode' },
    { method: 'revealInFinder', call: () => api.revealInFinder('/code/app'), channel: 'open:finder' },
    { method: 'openTerminal', call: () => api.openTerminal('/code/app'), channel: 'open:terminal' },
  ])('$method invokes $channel with the path and returns what main resolves', async ({ call, channel }) => {
    electron.invoke.mockResolvedValueOnce({ ok: false, code: 'ENOENT' });
    await expect(call()).resolves.toEqual({ ok: false, code: 'ENOENT' });
    expect(electron.invoke).toHaveBeenCalledTimes(1);
    expect(electron.invoke).toHaveBeenCalledWith(channel, '/code/app');
  });
});
