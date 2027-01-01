// Shows a failed plugin run in place of the plugin's content. `message` and
// `stderr` may echo hostile repo content (ADR-0047 clause 18), so both render
// only as React text children, and `message` also as a `title` attribute in
// the one-line form (ADR-0049 clauses 2 and 3).

import * as stylex from '@stylexjs/stylex';
import type { PluginJobFailure, PluginRunErrorKind, PluginRunResult } from '../../shared/types';
import { Disclosure } from '../components/Disclosure';

export type FailedPluginRunResult = Extract<PluginRunResult, { ok: false }>;

/** The card for a failed job call. `answer` and `cancel` never return `DUPLICATE`; if one did, it shows as refused. */
export function answerFailureCard(reply: PluginJobFailure): FailedPluginRunResult {
  if (reply.kind === 'FAILED') return reply.error;
  const kind = reply.kind === 'DUPLICATE' ? 'REFUSED' : reply.kind;
  return { ok: false, kind, message: reply.message, stderr: '' };
}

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
  // Drops the card's own box, for a place that is already one, such as an open Settings plugin row.
  bare: {
    backgroundColor: 'var(--color-transparent)',
    borderRadius: 0,
    borderStyle: 'none',
    borderWidth: 0,
    padding: 0,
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
  oneLineCard: {
    boxSizing: 'border-box',
    gap: 0,
    height: '100%',
    justifyContent: 'center',
    overflow: 'hidden',
    paddingBlock: 'var(--space-1)',
  },
  oneLine: {
    overflow: 'hidden',
    overflowWrap: 'normal',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  rowCard: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 'var(--space-item)',
    paddingBlock: 0,
    paddingInline: 'var(--space-item)',
  },
  // The fixed title stays whole and the message gives way. Only a card narrower than the title cuts it.
  rowTitle: {
    flexShrink: 0,
    maxWidth: '100%',
  },
  rowMessage: {
    flexBasis: 'auto',
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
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
  /**
   * Fits the card to a fixed-height box: the title and the message each take
   * one line, cut with an ellipsis, the full message goes in the message's
   * `title`, and the stderr disclosure is left out, since opening it would
   * need more height.
   */
  oneLine?: boolean;
  /**
   * With `oneLine`, puts the title and the message side by side on a single
   * row, for a box one row high such as the card's `repo.card` slot.
   */
  row?: boolean;
  /** Draws no border, background or padding, keeping only the error colour. */
  bare?: boolean;
}

/** The title for the error kind, the message, and the stderr behind a disclosure when there is any. */
export function PluginErrorCard({ result, oneLine = false, row = false, bare = false }: PluginErrorCardProps) {
  const title = PLUGIN_ERROR_TITLES[result.kind];
  const inRow = oneLine && row;
  return (
    <div
      role="group"
      aria-label={title}
      data-kind={result.kind}
      {...stylex.props(styles.card, oneLine && styles.oneLineCard, inRow && styles.rowCard, bare && styles.bare)}
    >
      <p {...stylex.props(styles.title, oneLine && styles.oneLine, inRow && styles.rowTitle)}>{title}</p>
      <p
        title={oneLine ? result.message : undefined}
        {...stylex.props(styles.message, oneLine && styles.oneLine, inRow && styles.rowMessage)}
      >
        {result.message}
      </p>
      {!oneLine && result.stderr !== '' && (
        <Disclosure label="Plugin stderr" triggerStyle={styles.trigger}>
          <pre {...stylex.props(styles.stderr)}>{result.stderr}</pre>
        </Disclosure>
      )}
    </div>
  );
}
