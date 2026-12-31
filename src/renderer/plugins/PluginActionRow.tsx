// A row of plugin action buttons: a page status's actions above its
// primitives, or a `done` event's next steps under the job's result (ADR-0062
// clause 7). Main checked every target against the plugin's latest `describe`
// before it sent the output (ADR-0061 clause 4), and the schemas cap the count
// (ADR-0061 clause 2), so the row draws every action it gets, in order.
//
// Every target goes through `PluginActionButton`, the card slot's button: a
// `{ run }` target with any preset input, and a `{ page }` or `{ page, input }`
// target that calls `openPage` and lets the caller show it. When either request returns
// `STALE`, or the page request rejects, an error card takes the pressed
// button's place and the other buttons stay. Labels and error text come from
// the plugin and render as React text children; each button's label also goes
// in its `title`, as `PluginActionButton` says (ADR-0049 clauses 2, 3 and 16).
//
// On a page, the first action draws with the primary button look and every
// later one with the secondary look (ADR-0071 clause 10). Next steps all draw
// as secondary. Each button's `data-variant` names the look it got. When an
// error card replaces the first button, the page has no primary button.

import * as stylex from '@stylexjs/stylex';
import { useState } from 'react';
import type { PageInput } from '../../shared/pluginViews';
import type { PluginAction, PluginJobsApi, PluginRunResult, PluginStatus, PluginStatusAction } from '../../shared/types';
import { controlStyles } from '../components/controlStyles';
import { PluginActionButton, type PluginActionVariant } from './PluginActionButton';
import { PluginErrorCard, type FailedPluginRunResult } from './PluginErrorCard';

/** What the row needs from the page or job that holds it. */
export interface PluginActionHandlers {
  /** The actions the plugin's latest `describe` declares, which `{ run }` targets name. */
  declared: readonly PluginAction[] | undefined;
  runAction: PluginJobsApi['runAction'];
  /** Opens the job `jobId` of the row's plugin, from a run button's Open control. */
  onOpenJob(jobId: string): void;
  /**
   * Opens the page `pageId` of the row's plugin. Without `input`, it asks main
   * for the page and resolves to the reply, and unless the reply is `STALE`
   * the caller also shows the page. With `input`, it may show the page at once
   * and resolve to `null`, because that page asks main itself (ADR-0069
   * clause 8). An action or list row's page target passes its `input`, when it
   * has one.
   */
  openPage(pageId: string, input?: PageInput): Promise<PluginRunResult<PluginStatus> | null>;
}

export interface PluginActionRowProps {
  /** The row's accessible name, such as "Page actions". */
  label: string;
  /** `page` for a page status's actions, `nextSteps` for a `done` event's next steps. */
  variant: 'page' | 'nextSteps';
  pluginPath: string;
  /** The output's actions. With none, the row renders nothing. */
  actions: readonly PluginStatusAction[] | undefined;
  /** The repo's realpath for a repo page or repo job, `null` for a nav page or no-repo job. */
  repo: string | null;
  handlers: PluginActionHandlers;
}

// Fixed text, so it never repeats what the plugin held.
export const ACTION_NOT_DECLARED: FailedPluginRunResult = {
  ok: false,
  kind: 'STALE',
  message: "The plugin's latest describe declares no such action.",
  stderr: '',
};

const styles = stylex.create({
  row: {
    alignItems: 'flex-start',
    display: 'flex',
    flexWrap: 'wrap',
    gap: 'var(--space-4)',
    minWidth: 0,
  },
  button: {
    maxWidth: '100%',
    overflowWrap: 'anywhere',
  },
});

export const ACTION_BUTTON_STYLES: Record<PluginActionVariant, stylex.StyleXStyles> = {
  primary: [controlStyles.button, controlStyles.primary, styles.button],
  secondary: [controlStyles.button, styles.button],
};

export function PluginActionRow({ label, variant: rowVariant, pluginPath, actions, repo, handlers }: PluginActionRowProps) {
  // Errors by action index. The list never reorders while shown, and its
  // labels may repeat, so the index is the only stable key.
  const [failures, setFailures] = useState<ReadonlyMap<number, FailedPluginRunResult>>(new Map());
  if (actions === undefined || actions.length === 0) return null;
  const fail = (index: number) => (failure: FailedPluginRunResult) =>
    setFailures((current) => new Map(current).set(index, failure));

  return (
    <div role="group" aria-label={label} {...stylex.props(styles.row)}>
      {actions.map(({ label: actionLabel, target }, index) => {
        const failure = failures.get(index);
        if (failure !== undefined) return <PluginErrorCard key={index} result={failure} />;
        const variant: PluginActionVariant = rowVariant === 'page' && index === 0 ? 'primary' : 'secondary';
        const buttonStyle = ACTION_BUTTON_STYLES[variant];
        if ('page' in target) {
          return (
            <PluginActionButton
              key={index}
              buttonLabel={actionLabel}
              openPage={() => (target.input === undefined ? handlers.openPage(target.page) : handlers.openPage(target.page, target.input))}
              onStale={fail(index)}
              buttonStyle={buttonStyle}
              variant={variant}
            />
          );
        }
        const declared = handlers.declared?.find((action) => action.id === target.run);
        // Main checked the target, but the plugin may have been described again since.
        if (declared === undefined) return <PluginErrorCard key={index} result={ACTION_NOT_DECLARED} />;
        return (
          <PluginActionButton
            key={index}
            pluginPath={pluginPath}
            action={declared}
            buttonLabel={actionLabel}
            repo={repo}
            runAction={handlers.runAction}
            onOpenJob={handlers.onOpenJob}
            buttonStyle={buttonStyle}
            variant={variant}
            presetInput={target.input}
            onStale={fail(index)}
          />
        );
      })}
    </div>
  );
}
