import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  deletePluginListFolds,
  getListGroupFold,
  listFoldsVersion,
  setListGroupFold,
  subscribeListFolds,
  type PluginListFoldKey,
} from './pluginListFoldStore';

const PLUGIN = '/plugins/deploy';
const OTHER = '/plugins/other';
const key = (overrides: Partial<PluginListFoldKey> = {}): PluginListFoldKey => ({
  pluginPath: PLUGIN,
  viewId: 'overview',
  repoRealpath: '/repos/app',
  groupLabel: 'Done',
  ...overrides,
});

afterEach(() => {
  deletePluginListFolds(PLUGIN);
  deletePluginListFolds(OTHER);
});

describe('pluginListFoldStore', () => {
  it('returns undefined for a key with no entry', () => {
    expect(getListGroupFold(key())).toBeUndefined();
  });

  it('returns the last value set for a key', () => {
    setListGroupFold(key(), true);
    setListGroupFold(key(), false);
    expect(getListGroupFold(key())).toBe(false);
    setListGroupFold(key(), true);
    expect(getListGroupFold(key())).toBe(true);
  });

  it('keeps a null repo apart from a path, and from the string "null"', () => {
    setListGroupFold(key({ repoRealpath: null }), true);
    setListGroupFold(key({ repoRealpath: '/repos/app' }), false);
    expect(getListGroupFold(key({ repoRealpath: null }))).toBe(true);
    expect(getListGroupFold(key({ repoRealpath: '/repos/app' }))).toBe(false);
    expect(getListGroupFold(key({ repoRealpath: 'null' }))).toBeUndefined();
  });

  it.each<[string, Partial<PluginListFoldKey>]>([
    ['plugin path', { pluginPath: OTHER }],
    ['view id', { viewId: 'job:1' }],
    ['group label', { groupLabel: 'Open' }],
  ])('keeps keys that differ only in the %s apart', (_field, other) => {
    setListGroupFold(key(), true);
    expect(getListGroupFold(key(other))).toBeUndefined();
  });

  it('deletes every entry of one plugin and keeps the other plugins’ entries', () => {
    setListGroupFold(key(), true);
    setListGroupFold(key({ viewId: 'job:7', repoRealpath: null, groupLabel: 'Open' }), false);
    setListGroupFold(key({ pluginPath: OTHER }), true);
    deletePluginListFolds(PLUGIN);
    expect(getListGroupFold(key())).toBeUndefined();
    expect(getListGroupFold(key({ viewId: 'job:7', repoRealpath: null, groupLabel: 'Open' }))).toBeUndefined();
    expect(getListGroupFold(key({ pluginPath: OTHER }))).toBe(true);
  });

  it('tells listeners of each change, and not of a delete that removed nothing', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeListFolds(listener);
    const before = listFoldsVersion();
    setListGroupFold(key(), true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listFoldsVersion()).not.toBe(before);
    deletePluginListFolds(OTHER);
    expect(listener).toHaveBeenCalledTimes(1);
    deletePluginListFolds(PLUGIN);
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    setListGroupFold(key(), false);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
