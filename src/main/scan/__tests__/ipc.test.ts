import { describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, type ScanEvent } from '../../../shared/types';
import { registerScanIpc, type ScanEventTarget } from '../ipc';
import { runScan, type ScanRequest } from '../orchestrator';
import type { walkRoots } from '../walker';

vi.mock('../../git/runGit', () => ({
  runGit: vi.fn(async () => ({ ok: true, stdout: '' })),
}));

function setup(getSettings = () => ({ roots: ['/root'], skipList: ['node_modules'], ignorePatterns: ['**/tmp'] })) {
  let listener: ((event: { sender: ScanEventTarget }) => void) | undefined;
  const ipcMain = {
    on: vi.fn((channel: string, fn: typeof listener) => {
      expect(channel).toBe(IPC_CHANNELS.scanStart);
      listener = fn;
    }),
  };
  const sent: ScanEvent[] = [];
  const sender: ScanEventTarget = {
    send: (channel, event) => {
      expect(channel).toBe(IPC_CHANNELS.scanEvent);
      sent.push(event);
    },
    isDestroyed: () => false,
  };

  // A walk that stays open until the test releases it, so a scan is in flight.
  let release!: () => void;
  const walkCalls: { roots: readonly string[]; options: ScanRequest }[] = [];
  const walk = vi.fn<typeof walkRoots>(async (roots, options) => {
    walkCalls.push({ roots, options: options as ScanRequest });
    if (roots.length === 0) return;
    await new Promise<void>((resolve) => {
      release = resolve;
    });
  });
  const scan = vi.fn<typeof runScan>((request, emit) => runScan(request, emit, { walk }));
  const ipc = registerScanIpc({ ipcMain, getSettings, runScan: scan });

  return {
    sent,
    scan,
    walkCalls,
    ipc,
    start: () => listener!({ sender }),
    release: () => release(),
  };
}

describe('scan:start', () => {
  it('reads roots, skipList and ignorePatterns from settings and runs the walker', async () => {
    const t = setup();
    t.start();
    await vi.waitFor(() => expect(t.walkCalls).toHaveLength(1));
    t.release();
    await t.ipc.idle();

    expect(t.walkCalls[0]!.roots).toEqual(['/root']);
    expect(t.walkCalls[0]!.options).toMatchObject({ skipList: ['node_modules'], ignorePatterns: ['**/tmp'] });
  });

  it('ignores a request while a scan runs, and brackets each run', async () => {
    const t = setup();
    t.start();
    await vi.waitFor(() => expect(t.walkCalls).toHaveLength(1));
    t.start();
    t.start();
    expect(t.scan).toHaveBeenCalledTimes(1);

    t.release();
    await t.ipc.idle();
    expect(t.sent.map((event) => event.type)).toEqual(['scanStarted', 'scanFinished']);

    t.start();
    await vi.waitFor(() => expect(t.walkCalls).toHaveLength(2));
    t.release();
    await t.ipc.idle();

    expect(t.scan).toHaveBeenCalledTimes(2);
    expect(t.sent.map((event) => event.type)).toEqual([
      'scanStarted',
      'scanFinished',
      'scanStarted',
      'scanFinished',
    ]);
  });

  it('closes a request whose settings read fails, then accepts the next one', async () => {
    const getSettings = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('not loaded');
      })
      .mockReturnValue({ roots: [], skipList: [], ignorePatterns: [] });
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = setup(getSettings);

    t.start();
    await t.ipc.idle();
    expect(t.scan).not.toHaveBeenCalled();
    expect(t.sent).toEqual([{ type: 'scanStarted', roots: [] }, { type: 'scanFinished' }]);

    t.start();
    await t.ipc.idle();

    expect(t.scan).toHaveBeenCalledTimes(1);
    expect(t.sent.map((event) => event.type)).toEqual(['scanStarted', 'scanFinished', 'scanStarted', 'scanFinished']);
    errorLog.mockRestore();
  });

  it('stops sending once the window is gone', async () => {
    let listener: ((event: { sender: ScanEventTarget }) => void) | undefined;
    const send = vi.fn();
    const ipc = registerScanIpc({
      ipcMain: { on: (_channel, fn) => (listener = fn) },
      getSettings: () => ({ roots: [], skipList: [], ignorePatterns: [] }),
    });
    listener!({ sender: { send, isDestroyed: () => true } });
    await ipc.idle();
    expect(send).not.toHaveBeenCalled();
  });
});
