// Lives apart from `JobThreadPage.tsx` so the card slot buttons can name a
// job without loading the job page, which imports `PluginActionButton`.

import type { PluginAction } from '../../shared/types';

/** The label of the action that started the job, or its id when the plugin no longer declares it. */
export function actionLabel(actions: readonly PluginAction[] | undefined, actionId: string): string {
  return actions?.find((action) => action.id === actionId)?.label ?? actionId;
}
