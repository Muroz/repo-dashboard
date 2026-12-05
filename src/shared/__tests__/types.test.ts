import { describe, expect, expectTypeOf, it } from 'vitest';
import { IPC_CHANNELS, type PluginCardResult, type PluginRunErrorKind, type PluginStatus } from '../types';

const base = { scanId: 3, pluginPath: '/plugins/one', viewId: 'summary', repoRealpath: '/repos/a' };

/** What a renderer does with a result: the value on success, the kind and texts on an error. */
function describeResult(card: PluginCardResult): string {
  if (card.result.ok) return `ok ${card.result.value.primitives.length}`;
  return `${card.result.kind} ${card.result.message} ${card.result.stderr}`;
}

describe('PluginCardResult', () => {
  it('goes out on the plugins:cardResult channel', () => {
    expect(IPC_CHANNELS.pluginCardResult).toBe('plugins:cardResult');
  });

  it('carries the scan id, plugin path, view id and repo realpath', () => {
    expectTypeOf<PluginCardResult>().toHaveProperty('scanId').toEqualTypeOf<number>();
    expectTypeOf<PluginCardResult>().toHaveProperty('pluginPath').toEqualTypeOf<string>();
    expectTypeOf<PluginCardResult>().toHaveProperty('viewId').toEqualTypeOf<string>();
    expectTypeOf<PluginCardResult>().toHaveProperty('repoRealpath').toEqualTypeOf<string>();
  });

  it('narrows a success to a status value', () => {
    const card: PluginCardResult = { ...base, result: { ok: true, value: { protocolVersion: 0, primitives: [{}, {}] } } };
    if (card.result.ok) expectTypeOf(card.result.value).toEqualTypeOf<PluginStatus>();
    expect(describeResult(card)).toBe('ok 2');
  });

  it.each<PluginRunErrorKind>(['TIMEOUT', 'EXIT', 'OUTPUT_CAP', 'NOT_JSON', 'SCHEMA', 'SPAWN', 'STALE', 'NEEDS_REVIEW'])(
    'narrows a %s error to its kind, message and stderr',
    (kind) => {
      const card: PluginCardResult = { ...base, result: { ok: false, kind, message: 'why', stderr: 'err' } };
      expect(describeResult(card)).toBe(`${kind} why err`);
    },
  );

  it('rejects a result with no repo realpath or a non-number scan id', () => {
    // @ts-expect-error repoRealpath is required.
    const noRepo: PluginCardResult = { scanId: 1, pluginPath: '/p', viewId: 'v', result: { ok: true, value: { protocolVersion: 0, primitives: [] } } };
    // @ts-expect-error scanId is a number.
    const textId: PluginCardResult = { ...base, scanId: '1', result: { ok: true, value: { protocolVersion: 0, primitives: [] } } };
    expect([noRepo, textId]).toHaveLength(2);
  });
});
