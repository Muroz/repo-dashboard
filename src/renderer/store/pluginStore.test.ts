import { describe, expect, it, vi } from 'vitest';
import type { PluginRunResult, PluginStatus } from '../../shared/types';
import {
  cardResults,
  createPluginStore,
  hasCardSlot,
  navEntries,
  navPages,
  pageDeclaresInputs,
  resultAge,
  scanViewKey,
  settingsSections,
  type EnabledPlugin,
  type IncomingCardResult,
} from './pluginStore';

const ALPHA = '/plugins/alpha';
const BETA = '/plugins/beta';
const REPO = '/code/app';
const OTHER_REPO = '/code/lib';

const alpha: EnabledPlugin = {
  path: ALPHA,
  contributions: [
    { kind: 'repo.card', id: 'card', view: 'status' },
    { kind: 'repo.page', id: 'details', view: 'details' },
    { kind: 'nav.page', id: 'overview', view: 'overview' },
    { kind: 'settings.section', id: 'prefs' },
  ],
};
const beta: EnabledPlugin = { path: BETA, contributions: [{ kind: 'repo.card', id: 'card', view: 'status' }] };
const pagesOnly: EnabledPlugin = { path: BETA, contributions: [{ kind: 'nav.page', id: 'overview', view: 'overview' }] };

const ok: PluginRunResult<PluginStatus> = { ok: true, value: { protocolVersion: 0, primitives: [] } };
const failure = (kind: 'NEEDS_REVIEW' | 'TIMEOUT'): PluginRunResult<PluginStatus> => ({
  ok: false,
  kind,
  message: kind,
  stderr: '',
});

const card = (overrides: Partial<IncomingCardResult> = {}): IncomingCardResult => ({
  scanId: 1,
  pluginPath: ALPHA,
  viewId: 'status',
  repoRealpath: REPO,
  result: ok,
  ...overrides,
});

describe('results for a plugin pending approval (ADR-0059)', () => {
  it('holds a result that arrives before its contributions, then applies it when setContributions lists the plugin', () => {
    const store = createPluginStore();
    store.scanStarted(1);
    store.markPendingApproval(ALPHA);
    store.applyResult(card());
    expect(cardResults(store.getState(), REPO)).toEqual([]);
    store.setContributions([alpha]);
    expect(cardResults(store.getState(), REPO)).toEqual([card()]);
    expect(store.getState().pendingApproval.size).toBe(0);
  });

  it('ignores a result for a plugin that is neither held nor pending', () => {
    const store = createPluginStore();
    store.scanStarted(1);
    store.applyResult(card());
    store.setContributions([alpha]);
    expect(cardResults(store.getState(), REPO)).toEqual([]);
  });

  it('discards held results when setContributions does not list the plugin, and stops holding', () => {
    const store = createPluginStore();
    store.scanStarted(1);
    store.markPendingApproval(ALPHA);
    store.applyResult(card());
    store.setContributions([beta]);
    expect(store.getState().pendingApproval.size).toBe(0);
    store.applyResult(card({ repoRealpath: OTHER_REPO }));
    store.setContributions([alpha, beta]);
    expect(store.getState().results.size).toBe(0);
  });

  it('discards held results and clears the slots when the plugin is disabled', () => {
    const store = createPluginStore();
    store.setContributions([alpha]);
    store.scanStarted(1);
    store.applyResult(card());
    store.pluginDisabledInSettings(ALPHA);
    store.markPendingApproval(ALPHA);
    store.applyResult(card({ repoRealpath: OTHER_REPO }));
    store.pluginDisabledInSettings(ALPHA);
    store.setContributions([alpha]);
    expect(store.getState().results.size).toBe(0);
  });

  it('still drops a held result whose scan id is older than the latest', () => {
    const store = createPluginStore();
    store.scanStarted(1);
    store.markPendingApproval(ALPHA);
    store.applyResult(card({ scanId: 1 }));
    // A newer scan starts while the result is held.
    store.scanStarted(2);
    store.applyResult(card({ scanId: 1, repoRealpath: OTHER_REPO }));
    store.setContributions([alpha]);
    expect(store.getState().results.size).toBe(0);
  });

  it('keeps a result that arrives after setContributions listed the plugin', () => {
    const store = createPluginStore();
    store.scanStarted(1);
    store.markPendingApproval(ALPHA);
    store.setContributions([alpha]);
    store.applyResult(card());
    expect(cardResults(store.getState(), REPO)).toEqual([card()]);
  });
});

describe('plugin store', () => {
  it('ignores a result tagged with a scan id older than the latest', () => {
    const store = createPluginStore();
    store.setContributions([alpha]);
    store.scanStarted(1);
    store.scanStarted(2);
    store.applyResult(card({ scanId: 1 }));
    expect(cardResults(store.getState(), REPO)).toEqual([]);
    store.applyResult(card({ scanId: 2 }));
    expect(cardResults(store.getState(), REPO)).toEqual([card({ scanId: 2 })]);
  });

  it('ignores an older result after a result from a newer scan, even before that scan starts here', () => {
    const store = createPluginStore();
    store.setContributions([alpha]);
    store.scanStarted(1);
    store.applyResult(card({ scanId: 2, repoRealpath: OTHER_REPO }));
    store.applyResult(card({ scanId: 1 }));
    expect(cardResults(store.getState(), REPO)).toEqual([]);
    expect(store.getState().latestScanId).toBe(2);
  });

  it('ignores a scanStarted older than the latest', () => {
    const store = createPluginStore();
    store.scanStarted(3);
    store.scanStarted(2);
    expect(store.getState().latestScanId).toBe(3);
  });

  it('removes results for a repo realpath missing from the finished scan', () => {
    const store = createPluginStore();
    store.setContributions([alpha]);
    store.scanStarted(1);
    store.applyResult(card());
    store.applyResult(card({ repoRealpath: OTHER_REPO }));
    store.scanFinished(1, [OTHER_REPO]);
    expect(cardResults(store.getState(), REPO)).toEqual([]);
    expect(cardResults(store.getState(), OTHER_REPO)).toHaveLength(1);
  });

  it('keeps results when an older scan finishes', () => {
    const store = createPluginStore();
    store.setContributions([alpha]);
    store.scanStarted(1);
    store.scanStarted(2);
    store.applyResult(card({ scanId: 2 }));
    store.scanFinished(1, []);
    expect(cardResults(store.getState(), REPO)).toHaveLength(1);
  });

  type Store = ReturnType<typeof createPluginStore>;
  const ALPHA_VIEW = scanViewKey({ pluginPath: ALPHA, viewId: 'status' });
  const BETA_VIEW = scanViewKey({ pluginPath: BETA, viewId: 'status' });
  it.each<[string, (store: Store) => void, number, string[]]>([
    [
      'a finish with a same-id result for a found repo',
      (store) => {
        store.scanStarted(1);
        store.applyResult(card());
        store.scanFinished(1, [REPO]);
      },
      1,
      [ALPHA_VIEW],
    ],
    [
      'a finish whose same-id result is for a repo the scan did not find',
      (store) => {
        store.scanStarted(1);
        store.applyResult(card({ repoRealpath: OTHER_REPO }));
        store.scanFinished(1, [REPO]);
      },
      1,
      [],
    ],
    [
      'an older scan finishing after a newer one started',
      (store) => {
        store.scanStarted(1);
        store.applyResult(card());
        store.scanFinished(1, [REPO]);
        store.scanStarted(2);
        store.applyResult(card({ scanId: 2, pluginPath: BETA }));
        store.scanFinished(1, [REPO]);
      },
      1,
      [ALPHA_VIEW],
    ],
    [
      'a finish with only results from an older scan',
      (store) => {
        store.scanStarted(1);
        store.applyResult(card());
        store.scanStarted(2);
        store.scanFinished(2, [REPO]);
      },
      2,
      [],
    ],
    [
      'a repeated finish after an approval result with the same id',
      (store) => {
        store.scanStarted(1);
        store.applyResult(card());
        store.scanFinished(1, [REPO]);
        store.applyResult(card({ pluginPath: BETA }));
        store.scanFinished(1, [REPO]);
      },
      1,
      [ALPHA_VIEW],
    ],
  ])('after %s, notes finishedScanId %i and finishedScanViews %j', (_name, steps, finishedScanId, views) => {
    const store = createPluginStore();
    store.setContributions([alpha, beta]);
    steps(store);
    expect(store.getState().finishedScanId).toBe(finishedScanId);
    expect([...store.getState().finishedScanViews]).toEqual(views);
  });

  it('removes results and contributions when the user disables a plugin in Settings', () => {
    const store = createPluginStore();
    store.setContributions([alpha, beta]);
    store.scanStarted(1);
    store.applyResult(card());
    store.applyResult(card({ pluginPath: BETA }));
    store.pluginDisabledInSettings(ALPHA);
    const state = store.getState();
    expect(state.contributions.has(ALPHA)).toBe(false);
    expect(cardResults(state, REPO).map((r) => r.pluginPath)).toEqual([BETA]);
    expect(navPages(state)).toEqual([]);
    expect(settingsSections(state)).toEqual([]);
  });

  it('ignores a late result for a plugin disabled in Settings', () => {
    const store = createPluginStore();
    store.setContributions([alpha]);
    store.scanStarted(1);
    store.pluginDisabledInSettings(ALPHA);
    store.applyResult(card());
    expect(store.getState().results.size).toBe(0);
  });

  it('drops results of a plugin that setContributions no longer lists', () => {
    const store = createPluginStore();
    store.setContributions([alpha, beta]);
    store.scanStarted(1);
    store.applyResult(card());
    store.applyResult(card({ pluginPath: BETA }));
    store.setContributions([beta]);
    expect(cardResults(store.getState(), REPO).map((r) => r.pluginPath)).toEqual([BETA]);
  });

  it('keeps the repo.card contribution of a NEEDS_REVIEW plugin marked needs-review, with a card slot', () => {
    const store = createPluginStore();
    store.setContributions([alpha]);
    store.scanStarted(1);
    const needsReview = card({ result: failure('NEEDS_REVIEW') });
    store.applyResult(needsReview);
    store.setContributions([]);
    const state = store.getState();
    expect(state.contributions.get(ALPHA)).toEqual([{ kind: 'repo.card', id: 'card', view: 'status', needsReview: true }]);
    expect(hasCardSlot(state)).toBe(true);
    expect(cardResults(state, REPO)).toEqual([needsReview]);
    expect(navPages(state)).toEqual([]);
    expect(settingsSections(state)).toEqual([]);
  });

  it('marks nothing needs-review for another error kind', () => {
    const store = createPluginStore();
    store.setContributions([alpha]);
    store.scanStarted(1);
    store.applyResult(card({ result: failure('TIMEOUT') }));
    store.setContributions([]);
    const state = store.getState();
    expect(state.needsReview.size).toBe(0);
    expect(hasCardSlot(state)).toBe(false);
    expect(state.results.size).toBe(0);
  });

  it('clears the needs-review mark when the user approves the plugin again', () => {
    const store = createPluginStore();
    store.setContributions([alpha]);
    store.scanStarted(1);
    store.applyResult(card({ result: failure('NEEDS_REVIEW') }));
    store.setContributions([alpha]);
    const state = store.getState();
    expect(state.needsReview.size).toBe(0);
    expect(state.contributions.get(ALPHA)?.every((c) => !c.needsReview)).toBe(true);
    expect(navPages(state).map((c) => c.id)).toEqual(['overview']);
  });

  it('forgets a needs-review plugin the user disables in Settings', () => {
    const store = createPluginStore();
    store.setContributions([alpha]);
    store.scanStarted(1);
    store.applyResult(card({ result: failure('NEEDS_REVIEW') }));
    store.pluginDisabledInSettings(ALPHA);
    store.setContributions([]);
    const state = store.getState();
    expect(state.needsReview.size).toBe(0);
    expect(hasCardSlot(state)).toBe(false);
  });

  it('exposes the timestamp of a cached result for an age label', () => {
    const store = createPluginStore();
    store.setContributions([alpha]);
    store.scanStarted(1);
    store.applyResult(card({ cachedAt: 1_700_000_000_000 }));
    store.applyResult(card({ repoRealpath: OTHER_REPO }));
    const key = { pluginPath: ALPHA, viewId: 'status' };
    expect(resultAge(store.getState(), { ...key, repoRealpath: REPO })).toBe(1_700_000_000_000);
    expect(resultAge(store.getState(), { ...key, repoRealpath: OTHER_REPO })).toBeUndefined();
    expect(store.getState().results.get(`${ALPHA}\0status\0${OTHER_REPO}`)).not.toHaveProperty('cachedAt');
  });

  it('reports no card slot, nav pages or settings sections with no enabled plugin', () => {
    const empty = createPluginStore().getState();
    expect(hasCardSlot(empty)).toBe(false);
    expect(navPages(empty)).toEqual([]);
    expect(settingsSections(empty)).toEqual([]);
    expect(cardResults(empty, REPO)).toEqual([]);

    const store = createPluginStore();
    store.setContributions([alpha]);
    store.setContributions([]);
    expect(hasCardSlot(store.getState())).toBe(false);
    expect(navPages(store.getState())).toEqual([]);
    expect(settingsSections(store.getState())).toEqual([]);
  });

  it('reports a card slot only when an enabled plugin declares repo.card', () => {
    const store = createPluginStore();
    store.setContributions([pagesOnly]);
    expect(hasCardSlot(store.getState())).toBe(false);
    store.setContributions([alpha]);
    expect(hasCardSlot(store.getState())).toBe(true);
  });

  it('gives each nav page the path of the plugin that declares it, in plugin order', () => {
    const store = createPluginStore();
    store.setContributions([pagesOnly, alpha]);
    expect(navPages(store.getState())).toEqual([
      { kind: 'nav.page', id: 'overview', view: 'overview', needsReview: false, pluginPath: BETA },
      { kind: 'nav.page', id: 'overview', view: 'overview', needsReview: false, pluginPath: ALPHA },
    ]);
  });

  it('gives the header no nav entry for a nav page that declares inputs, and keeps it in navPages for targets', () => {
    const store = createPluginStore();
    store.setContributions([
      {
        path: ALPHA,
        contributions: [
          { kind: 'nav.page', id: 'overview', view: 'overview' },
          { kind: 'nav.page', id: 'task', view: 'task', inputs: ['task'] },
          { kind: 'nav.page', id: 'empty-inputs', view: 'empty-inputs', inputs: [] },
        ],
      },
    ]);
    expect(navEntries(store.getState()).map((page) => page.id)).toEqual(['overview', 'empty-inputs']);
    expect(navPages(store.getState()).map((page) => page.id)).toEqual(['overview', 'task', 'empty-inputs']);
  });

  it.each<[string, { inputs?: string[] }, boolean]>([
    ['one declared key', { inputs: ['task'] }, true],
    ['an empty inputs list', { inputs: [] }, false],
    ['no inputs', {}, false],
  ])('pageDeclaresInputs, for a page with %s, gives %s', (_name, page, expected) => {
    expect(pageDeclaresInputs(page)).toBe(expected);
  });

  it('orders one repo’s card results by plugin', () => {
    const store = createPluginStore();
    store.setContributions([alpha, beta]);
    store.scanStarted(1);
    store.applyResult(card({ pluginPath: BETA }));
    store.applyResult(card());
    expect(cardResults(store.getState(), REPO).map((r) => r.pluginPath)).toEqual([ALPHA, BETA]);
  });

  it('notifies listeners on a change and not on an ignored event', () => {
    const store = createPluginStore();
    const listener = vi.fn();
    const stop = store.subscribe(listener);
    store.applyResult(card());
    expect(listener).not.toHaveBeenCalled();
    store.setContributions([alpha]);
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    store.scanStarted(1);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
