import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createJobPool, JOB_CALL_LIMIT, submitJobCall, type JobCallContext } from '../../src/main/plugins/jobPool';
import { hashPluginFiles } from '../../src/main/plugins/pluginHash';
import type { PluginRecord, PluginRunResult } from '../../src/shared/types';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn() };
});
vi.mock('../../src/main/plugins/shellEnv', () => ({ getLoadedShellEnv: () => null }));

/** A child process that stays running until the test ends it. */
class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  kill = vi.fn(() => true);
  closed = false;

  /** Prints `output` and exits with code 0. */
  finish(output: string): void {
    this.closed = true;
    this.stdout.end(output);
    this.stderr.end();
    this.emit('close', 0, null);
  }
}

const spawnMock = vi.mocked(spawn);
let children: FakeChild[] = [];
let dir = '';

const running = (): number => children.filter((child) => !child.closed).length;

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** Lets pending file reads and promise callbacks run, so a call the pool should hold back would have spawned by now. */
async function settle(): Promise<void> {
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
}

async function approvedV1(): Promise<PluginRecord> {
  const file = path.join(dir, 'plugin');
  writeFileSync(file, '#!/bin/sh\n');
  chmodSync(file, 0o755);
  const { command } = await hashPluginFiles({ path: file, kind: 'executable' });
  if (command === null) throw new Error('stub missing');
  return { path: file, kind: 'executable', enabled: true, approvedHashes: { command }, protocolVersion: 1 };
}

const context = (): JobCallContext => ({ store: { updatePlugin: vi.fn() }, describe: null });

beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'repo-dashboard-job-pool-')));
  children = [];
  spawnMock.mockReset();
  spawnMock.mockImplementation((() => {
    const child = new FakeChild();
    children.push(child);
    return child;
  }) as unknown as typeof spawn);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('JOB_CALL_LIMIT', () => {
  it('is 3, inside the 2 to 4 that ADR-0057 clause 2 allows', () => {
    expect(JOB_CALL_LIMIT).toBe(3);
  });
});

describe('submitJobCall', () => {
  it('runs six queued calls with at most JOB_CALL_LIMIT child processes at once, and finishes all six', async () => {
    const record = await approvedV1();
    const results = Array.from({ length: 6 }, (_, i) => submitJobCall(record, { verb: 'cancel', jobId: `job-${i}` }, context()));
    let peak = 0;

    await until(() => children.length === JOB_CALL_LIMIT);
    await settle();
    // The other three wait in the queue, not in spawn.
    expect(children).toHaveLength(JOB_CALL_LIMIT);

    while (children.some((child) => !child.closed) || children.length < 6) {
      peak = Math.max(peak, running());
      const open = children.find((child) => !child.closed);
      open?.finish(JSON.stringify({ protocolVersion: 1, state: 'cancelled' }));
      await settle();
    }

    expect(peak).toBe(JOB_CALL_LIMIT);
    await expect(Promise.all(results)).resolves.toEqual(
      Array.from({ length: 6 }, () => ({ ok: true, value: { protocolVersion: 1, state: 'cancelled' } })),
    );
    // Calls start in the order they were queued. The first JOB_CALL_LIMIT start
    // together, and each hashes the plugin file before it spawns, so they may
    // reach spawn in any order. Each later call starts only when a slot frees.
    const spawned = spawnMock.mock.calls.map((call) => (call[1] as string[])[2]);
    expect(spawned.slice(0, JOB_CALL_LIMIT).sort()).toEqual(['job-0', 'job-1', 'job-2']);
    expect(spawned.slice(JOB_CALL_LIMIT)).toEqual(['job-3', 'job-4', 'job-5']);
  });
});

describe('createJobPool', () => {
  type Run = NonNullable<Parameters<typeof createJobPool>[0]>;
  const ok: PluginRunResult = { ok: true, value: { protocolVersion: 1 } };

  it('frees the slot when a call throws, and rejects that call alone', async () => {
    const record = await approvedV1();
    let calls = 0;
    const run = vi.fn((async () => {
      calls++;
      if (calls <= JOB_CALL_LIMIT) throw new Error(`call ${calls} failed`);
      return ok;
    }) as unknown as Run);
    const pool = createJobPool(run);
    const call = { verb: 'cancel', jobId: 'job-1' } as const;
    const results = await Promise.allSettled(
      Array.from({ length: JOB_CALL_LIMIT + 1 }, () => pool.submitJobCall(record, call, context())),
    );
    expect(results.map((result) => result.status)).toEqual([...Array(JOB_CALL_LIMIT).fill('rejected'), 'fulfilled']);
    expect(run).toHaveBeenCalledTimes(JOB_CALL_LIMIT + 1);
  });

  it('frees the slot when a call throws before it returns a promise', async () => {
    const record = await approvedV1();
    let first = true;
    const run = vi.fn(((): Promise<PluginRunResult> => {
      if (first) {
        first = false;
        throw new Error('sync');
      }
      return Promise.resolve(ok);
    }) as unknown as Run);
    const pool = createJobPool(run);
    const call = { verb: 'cancel', jobId: 'job-1' } as const;
    await expect(pool.submitJobCall(record, call, context())).rejects.toThrow('sync');
    await expect(pool.submitJobCall(record, call, context())).resolves.toEqual(ok);
  });

  it('passes the record, call and context to the runner unchanged', async () => {
    const record = await approvedV1();
    const run = vi.fn((async () => ok) as unknown as Run);
    const ctx = context();
    const call = { verb: 'message', jobId: 'job-1', text: 'hi' } as const;
    await createJobPool(run).submitJobCall(record, call, ctx);
    expect(run).toHaveBeenCalledExactlyOnceWith(record, call, ctx);
  });
});
