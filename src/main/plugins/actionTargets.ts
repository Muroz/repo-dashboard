// Checks the targets of a `status` output's actions against the plugin's latest
// valid `describe`, which a schema can't do because the two come from separate
// runs.

import type { PluginDescribe, PluginStatus } from '../../shared/types';

const PAGE_KINDS = new Set(['repo.page', 'nav.page']);

// The version 1 status schema also allows `{ run }`, which `PluginStatus`
// doesn't type. The schema allows exactly one of the two keys.
type ActionTarget = { page: string; run?: undefined } | { run: string; page?: undefined };

/**
 * A message naming the first action in `status` whose target `describe`
 * doesn't back, or `null` when every target is backed. A `page` target must
 * name a `repo.page` or `nav.page` contribution. A `run` target must name an
 * action that `describe` declares with `scope: 'repo'` (ADR-0058 clause 3).
 * Both arguments must already have passed the schemas of one protocol version.
 */
export function actionTargetError(describe: PluginDescribe, status: PluginStatus): string | null {
  const pages = new Set(
    describe.contributions.filter((contribution) => PAGE_KINDS.has(contribution.kind)).map((contribution) => contribution.id),
  );
  const declared = Array.isArray(describe.actions) ? (describe.actions as { id: string; scope: string }[]) : [];
  const repoActions = new Set(declared.filter((action) => action.scope === 'repo').map((action) => action.id));

  const actions = status.actions ?? [];
  for (const [index, action] of actions.entries()) {
    const target = action.target as ActionTarget;
    if (target.run !== undefined) {
      if (!repoActions.has(target.run)) return `/actions/${index}/target/run names no action with repo scope in the latest describe`;
    } else if (!pages.has(target.page)) {
      return `/actions/${index}/target/page names no repo.page or nav.page in the latest describe`;
    }
  }
  return null;
}
