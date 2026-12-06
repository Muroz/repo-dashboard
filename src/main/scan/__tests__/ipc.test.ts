import { describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, type ScanEvent } from '../../../shared/types';
import { registerScanIpc, type ScanEventTarget } from '../ipc';
import { runScan, type ScanRequest, type ScanResult } from '../orchestrator';
import type { walkRoots } from '../walker';

vi.mock('../../git/runGit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../git/runGit')>()),
  runGit: vi.fn(async () => ({ ok: true, stdout: '' })),
  locateGit: () => '/usr/bin/git',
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
  const log: string[] = [];
  const sender: ScanEventTarget = {
    send: (channel, event) => {
      expect(channel).toBe(IPC_CHANNELS.scanEvent);
      sent.push(event as ScanEvent);
      log.push((event as ScanEvent).type);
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
  const onScanResult = vi.fn(async (_result: ScanResult) => {
    log.push('onScanResult');
  });
  const ipc = registerScanIpc({ ipcMain, getSettings, runScan: scan, onScanResult });

  return {
    sent,
    log,
    scan,
    onScanResult,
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

  it.each([
    { saved: undefined, passed: false },
    { saved: false, passed: false },
    { saved: true, passed: true },
  ])('passes fetchOnRefresh $passed to the scan when settings hold $saved', async ({ saved, passed }) => {
    const t = setup(() => ({
      roots: [],
      skipList: [],
      ignorePatterns: [],
      ...(saved === undefined ? {} : { fetchOnRefresh: saved }),
    }));
    t.start();
    await t.ipc.idle();
    expect(t.scan.mock.calls[0]![0].fetchOnRefresh).toBe(passed);
  });

  it('reports the running scan through running(), and null before and after it', async () => {
    const t = setup();
    expect(t.ipc.running()).toBeNull();
    t.start();
    const running = t.ipc.running();
    expect(running).not.toBeNull();
    await vi.waitFor(() => expect(t.walkCalls).toHaveLength(1));
    t.release();
    await running;
    await t.ipc.idle();
    expect(t.ipc.running()).toBeNull();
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
    expect(t.sent.map((event) => event.type)).toEqual(['scanStarted', 'discoveryFinished', 'scanFinished']);

    t.start();
    await vi.waitFor(() => expect(t.walkCalls).toHaveLength(2));
    t.release();
    await t.ipc.idle();

    expect(t.scan).toHaveBeenCalledTimes(2);
    expect(t.sent.map((event) => event.type)).toEqual([
      'scanStarted',
      'discoveryFinished',
      'scanFinished',
      'scanStarted',
      'discoveryFinished',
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
    expect(t.sent.map((event) => event.type)).toEqual([
      'scanStarted',
      'scanFinished',
      'scanStarted',
      'discoveryFinished',
      'scanFinished',
    ]);
    errorLog.mockRestore();
  });

  it('passes each scan result to onScanResult before it sends scanFinished, on every scan', async () => {
    const t = setup();
    for (const round of [1, 2]) {
      t.start();
      await vi.waitFor(() => expect(t.walkCalls).toHaveLength(round));
      t.release();
      await t.ipc.idle();
    }

    expect(t.log).toEqual([
      'scanStarted',
      'discoveryFinished',
      'onScanResult',
      'scanFinished',
      'scanStarted',
      'discoveryFinished',
      'onScanResult',
      'scanFinished',
    ]);
    expect(t.onScanResult).toHaveBeenNthCalledWith(1, { roots: ['/root'], repos: [], grouped: [], rootErrors: [], dirErrors: [] });
  });

  it('logs a failed onScanResult and still finishes the scan', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = setup();
    t.onScanResult.mockRejectedValueOnce(new Error('disk full'));
    t.start();
    await vi.waitFor(() => expect(t.walkCalls).toHaveLength(1));
    t.release();
    await t.ipc.idle();

    expect(t.sent.map((event) => event.type)).toEqual(['scanStarted', 'discoveryFinished', 'scanFinished']);
    expect(errorLog).toHaveBeenCalledWith('Could not reconcile notes after the scan', expect.any(Error));
    errorLog.mockRestore();
  });

  it('sends scanFinished but skips onScanResult when the scan throws', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    let listener: ((event: { sender: ScanEventTarget }) => void) | undefined;
    const sent: ScanEvent[] = [];
    const onScanResult = vi.fn(async () => undefined);
    const ipc = registerScanIpc({
      ipcMain: { on: (_channel, fn) => (listener = fn) },
      getSettings: () => ({ roots: ['/root'], skipList: [], ignorePatterns: [] }),
      runScan: (request, emit) =>
        runScan(request, emit, {
          walk: async () => {
            throw new Error('walk broke');
          },
        }),
      onScanResult,
    });
    listener!({ sender: { send: (_channel, event) => sent.push(event as ScanEvent), isDestroyed: () => false } });
    await ipc.idle();

    expect(onScanResult).not.toHaveBeenCalled();
    expect(sent.map((event) => event.type)).toEqual(['scanStarted', 'discoveryFinished', 'scanFinished']);
    expect(errorLog).toHaveBeenCalledWith('Scan failed', expect.any(Error));
    errorLog.mockRestore();
  });

  it('skips onScanResult when the settings read fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = setup(() => {
      throw new Error('not loaded');
    });
    t.start();
    await t.ipc.idle();
    expect(t.onScanResult).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('stops sending once the window is gone', async () => {
    let listener: ((event: { sender: ScanEventTarget }) => void) | undefined;
    const send = vi.fn();
    const ipc = registerScanIpc({
      ipcMain: { on: (_channel, fn) => (listener = fn) },
      getSettings: () => ({ roots: [], skipList: [], ignorePatterns: [] }),
      onScanResult: async () => undefined,
    });
    listener!({ sender: { send, isDestroyed: () => true } });
    await ipc.idle();
    expect(send).not.toHaveBeenCalled();
  });
});
