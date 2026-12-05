// Shows a failed plugin run in place of the plugin's content. `message` and
// `stderr` may echo hostile repo content (ADR-0047 clause 18), so both render
// only as React text children (ADR-0049 clauses 2 and 3).

import * as stylex from '@stylexjs/stylex';
import type { PluginRunErrorKind, PluginRunResult } from '../../shared/types';
import { Disclosure } from '../components/Disclosure';

export type FailedPluginRunResult = Extract<PluginRunResult, { ok: false }>;

/** The fixed title for each error kind. A `Record` makes a new kind fail the type check until it has a title. */
export const PLUGIN_ERROR_TITLES: Record<PluginRunErrorKind, string> = {
  TIMEOUT: 'Plugin timed out',
  EXIT: 'Plugin exited with an error',
  OUTPUT_CAP: 'Plugin output was too large',
  NOT_JSON: 'Plugin output is not JSON',
  SCHEMA: 'Plugin output is not valid',
  SPAWN: 'Plugin could not start',
  STALE: 'Plugin view is out of date',
  NEEDS_REVIEW: 'Plugin changed — review it in Settings',
  REFUSED: 'Plugin could not be reviewed',
};

const styles = stylex.create({
  card: {
    backgroundColor: 'var(--color-status-error-bg)',
    borderColor: 'var(--color-status-error-fg)',
    borderRadius: 'var(--radius-md)',
    borderStyle: 'solid',
    borderWidth: 1,
    color: 'var(--color-status-error-fg)',
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-2)',
    minWidth: 0,
    padding: 'var(--space-4)',
  },
  title: {
    fontSize: 'var(--font-size-md)',
    fontWeight: 'var(--font-weight-semibold)',
    lineHeight: 'var(--line-height-tight)',
    margin: 0,
  },
  message: {
    fontSize: 'var(--font-size-sm)',
    lineHeight: 'var(--line-height-normal)',
    margin: 0,
    overflowWrap: 'anywhere',
  },
  trigger: {
    alignSelf: 'flex-start',
    backgroundColor: {
      default: 'var(--color-transparent)',
      ':hover': 'var(--color-transparent)',
    },
    borderStyle: 'none',
    color: 'var(--color-status-error-fg)',
    fontSize: 'var(--font-size-sm)',
    padding: 0,
    textDecorationLine: 'underline',
  },
  stderr: {
    fontFamily: 'var(--font-family-mono)',
    fontSize: 'var(--font-size-xs)',
    lineHeight: 'var(--line-height-normal)',
    margin: 0,
    marginTop: 'var(--space-2)',
    overflowWrap: 'anywhere',
    whiteSpace: 'pre-wrap',
  },
});

export interface PluginErrorCardProps {
  result: FailedPluginRunResult;
}

/** The title for the error kind, the message, and the stderr behind a disclosure when there is any. */
export function PluginErrorCard({ result }: PluginErrorCardProps) {
  const title = PLUGIN_ERROR_TITLES[result.kind];
  return (
    <div role="group" aria-label={title} data-kind={result.kind} {...stylex.props(styles.card)}>
      <p {...stylex.props(styles.title)}>{title}</p>
      <p {...stylex.props(styles.message)}>{result.message}</p>
      {result.stderr !== '' && (
        <Disclosure label="Plugin stderr" triggerStyle={styles.trigger}>
          <pre {...stylex.props(styles.stderr)}>{result.stderr}</pre>
        </Disclosure>
      )}
    </div>
  );
}
