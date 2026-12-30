// Checks action and list item targets against the plugin's latest valid `describe`, which a
// schema can't do because the two come from separate runs. The check itself is
// `actionTargetErrors` or `listTargetErrors` in `protocol/validate.mjs`, where
// all validation code lives (ADR-0046 clause 4, ADR-0061 clauses 4 and 5,
// ADR-0068 clause 2).

import {
  actionTargetErrors,
  listTargetErrors,
  type ActionPlace,
  type DescribeForChecks,
  type PrimitiveWithTargets,
} from '../../../protocol/validate.mjs';
import type { PluginDescribe, PluginStatusAction } from '../../shared/types';

export type { ActionPlace };

/**
 * Where an action from a view of contribution `kind` appears: `"repo"` for
 * `repo.card` and `repo.page`, `"none"` for `nav.page`, and `null` for any
 * other kind, which shows no actions. A place says whether an action runs for
 * one repo (`"repo"`) or for no repo (`"none"`); a `run` target's action must
 * have a `scope` that matches it (ADR-0061 clause 4).
 */
export function contributionPlace(kind: string): ActionPlace | null {
  if (kind === 'repo.card' || kind === 'repo.page') return 'repo';
  if (kind === 'nav.page') return 'none';
  return null;
}

// `actionTargetErrors` messages read `/<index>/target: <problem>`, where the
// problem starts with the target key it concerns.
const TARGET_ERROR = /^\/(\d+)\/target: (page|run|input) /;

/**
 * The first target in `actions` that `describe` doesn't back at `place`, as a
 * message, or `null` when every target is backed. `pointer` is a prefix that
 * locates `actions` in the output, for example `/actions`, so the message
 * reads like `/actions/1/target/page names ...`. A bad page or run id keeps the
 * wording the app used before preset input existed; a bad preset input gives
 * the problem `actionTargetErrors` reports. Both values must already have
 * passed the schemas of one protocol version.
 */
export function actionTargetError(
  describe: PluginDescribe,
  actions: readonly PluginStatusAction[],
  place: ActionPlace,
  pointer: string,
): string | null {
  // `PluginDescribe` leaves `actions` untyped; the describe schema has
  // already checked the shape that `actionTargetErrors` reads.
  const [first] = actionTargetErrors(describe as DescribeForChecks, actions, place);
  if (first === undefined) return null;
  const match = TARGET_ERROR.exec(first);
  if (match === null || match[2] === 'input') return `${pointer}${first}`;
  const at = `${pointer}/${match[1]}/target`;
  if (match[2] === 'page') return `${at}/page names no repo.page or nav.page in the latest describe`;
  return `${at}/run names no action with ${place === 'repo' ? 'repo' : 'no-repo'} scope in the latest describe`;
}

/**
 * The first list item target in `primitives` that `describe` doesn't back at
 * `place`, as `listTargetErrors` reports it after `pointer`, or `null` when
 * every target is backed (ADR-0068 clause 2). `pointer` locates `primitives`
 * in the output, for example `/primitives`. Both values must already have
 * passed the version 1 schemas.
 */
export function listTargetError(
  describe: PluginDescribe,
  primitives: readonly unknown[],
  place: ActionPlace,
  pointer: string,
): string | null {
  // The schemas have already checked the list shape that `listTargetErrors` reads.
  const [first] = listTargetErrors(describe as DescribeForChecks, primitives as readonly PrimitiveWithTargets[], place);
  return first === undefined ? null : `${pointer}${first}`;
}
