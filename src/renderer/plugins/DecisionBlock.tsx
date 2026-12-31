// Draws a job's decision primitive (ADR-0058 clause 6): the first option as
// the main button, the others as secondary buttons, and one notes field.
// Every string in the decision came from a plugin and is hostile (clause 16).
// The title, option labels and detail title render as React text children;
// the summary and the detail's Markdown go only through `DocumentView`, which
// parses them with `documentBlocks.ts` (ADR-0049 clauses 3 and 4). The notes
// go to main as a plain string and are never rendered as markup.
//
// A click disables the buttons, even across a remount, because the jobs
// store holds the sent answer. If main accepts the answer, they stay disabled
// until the job's next event. If main replies `STALE`, the error card takes
// the block's place until that event and nothing enables (ADR-0058 clause
// 15). Any other failure, a rejected call included, shows under the options
// and enables them again (ADR-0064 clause 5, which amends ADR-0058 clause 7). A reply
// counts only for the send it answers, so a late reply to an earlier send
// never ends a newer send's wait.
//
// When the job's action is cancellable, the decision the job waits on shows
// the shared Cancel row under its options (ADR-0058 clause 8). The row stays
// while the cancel runs, even after the job leaves `waiting`, and its fixed
// height keeps the block the same height from Cancel to Cancelling… to a
// failure (ADR-0019 clause 5). Once the user confirms, the options and notes
// stay disabled, also when the cancel fails (ADR-0058 clause 15).

import * as stylex from '@stylexjs/stylex';
import { useId, useState, useSyncExternalStore } from 'react';
import type { PluginDecision, PluginJobFailure, PluginJobState, PluginJobsApi, PluginsApi } from '../../shared/types';
import {
  answerFailureFor,
  initialJobsState,
  isAnswered,
  isAnswerPending,
  latestOpenDecisionId,
  showsDecisionCancel,
  useJobsStore,
  type JobsState,
} from '../store/jobsStore';
import { controlStyles } from '../components/controlStyles';
import { CancelControl, useJobCancel } from './CancelControl';
import { DocumentView } from './DocumentView';
import { answerFailureCard, PluginErrorCard } from './PluginErrorCard';

export { answerFailureCard };

// Every value is a semantic token (ADR-0017 clauses 2 and 3). Each button and
// the notes field get the shared hover colour and `controlStyles.focusRing`
// (clause 7).
const styles = stylex.create({
  decision: {
    backgroundColor: 'var(--color-surface-raised)',
    borderColor: 'var(--color-border)',
    borderRadius: 'var(--radius-md)',
    borderStyle: 'solid',
    borderWidth: 1,
    color: 'var(--color-text)',
    display: 'flex',
    flexDirection: 'column',
    fontSize: 'var(--font-size-md)',
    gap: 'var(--space-5)',
    lineHeight: 'var(--line-height-normal)',
    minWidth: 0,
    overflowWrap: 'anywhere',
    padding: 'var(--space-6)',
  },
  title: {
    fontSize: 'var(--font-size-lg)',
    fontWeight: 'var(--font-weight-semibold)',
    lineHeight: 'var(--line-height-tight)',
    margin: 0,
  },
  detailTitle: {
    fontSize: 'var(--font-size-md)',
    fontWeight: 'var(--font-weight-semibold)',
    margin: 0,
  },
  notesField: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-2)',
  },
  notesLabel: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-sm)',
  },
  notes: {
    backgroundColor: 'var(--color-control-bg)',
    borderColor: {
      default: 'var(--color-control-border)',
      ':hover': 'var(--color-control-border-hover)',
    },
    borderRadius: 'var(--radius-sm)',
    borderStyle: 'solid',
    borderWidth: 1,
    color: 'var(--color-control-text)',
    fontFamily: 'var(--font-family-sans)',
    fontSize: 'var(--font-size-md)',
    lineHeight: 'var(--line-height-normal)',
    minHeight: 'var(--row-height-lg)',
    paddingBlock: 'var(--space-3)',
    paddingInline: 'var(--space-4)',
    resize: 'vertical',
  },
  row: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 'var(--space-4)',
  },
  confirm: {
    backgroundColor: 'var(--color-status-warning-bg)',
    borderRadius: 'var(--radius-sm)',
    color: 'var(--color-status-warning-fg)',
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-4)',
    padding: 'var(--space-5)',
  },
  confirmText: {
    margin: 0,
  },
  button: {
    borderRadius: 'var(--radius-sm)',
    borderStyle: 'solid',
    borderWidth: 1,
    cursor: { default: 'pointer', ':disabled': 'default' },
    fontFamily: 'var(--font-family-sans)',
    fontSize: 'var(--font-size-md)',
    fontWeight: 'var(--font-weight-medium)',
    minHeight: 'var(--row-height-md)',
    opacity: { default: null, ':disabled': 0.6 },
    paddingBlock: 'var(--space-3)',
    paddingInline: 'var(--space-5)',
  },
  main: {
    backgroundColor: 'var(--color-accent)',
    borderColor: 'var(--color-accent)',
    color: 'var(--color-on-accent)',
  },
  // Applied only to an enabled button, so a disabled one keeps its colour under the pointer.
  mainHover: {
    backgroundColor: { default: 'var(--color-accent)', ':hover': 'var(--color-accent-hover)' },
    borderColor: { default: 'var(--color-accent)', ':hover': 'var(--color-accent-hover)' },
  },
  secondary: {
    backgroundColor: 'var(--color-control-bg)',
    borderColor: 'var(--color-control-border)',
    color: 'var(--color-control-text)',
  },
  secondaryHover: {
    backgroundColor: { default: 'var(--color-control-bg)', ':hover': 'var(--color-control-bg-hover)' },
    borderColor: { default: 'var(--color-control-border)', ':hover': 'var(--color-control-border-hover)' },
  },
});

/** Props for a decision button: the first option's look when `main`, else the secondary look. */
function buttonProps(main: boolean, disabled: boolean) {
  return {
    'data-variant': main ? 'main' : 'secondary',
    ...stylex.props(
      controlStyles.focusRing,
      styles.button,
      main ? styles.main : styles.secondary,
      !disabled && (main ? styles.mainHover : styles.secondaryHover),
    ),
  };
}

// Fixed text: it doesn't repeat the rejection, which may hold anything.
export const ANSWER_UNSENT_MESSAGE = 'The app could not send the answer.';

const UNSENT: PluginJobFailure = {
  ok: false,
  kind: 'FAILED',
  error: { ok: false, kind: 'SPAWN', message: ANSWER_UNSENT_MESSAGE, stderr: '' },
};

/** The decision's `detail`, when it is a document primitive with Markdown. */
function detailDocument(detail: unknown): { title?: string; markdown: string } | null {
  if (typeof detail !== 'object' || detail === null) return null;
  const { title, markdown } = detail as Record<string, unknown>;
  if (typeof markdown !== 'string') return null;
  return typeof title === 'string' ? { title, markdown } : { markdown };
}

const noStore = (): (() => void) => () => {};

export interface DecisionBlockProps {
  pluginPath: string;
  jobId: string;
  decision: PluginDecision;
  /** `window.repoDashboard.jobs.answer`. */
  answer: PluginJobsApi['answer'];
  /** Whether the job's action is declared `cancellable`. Cancel shows only when it is. */
  cancellable: boolean;
  /** The job's state as the app last saw it. */
  jobState: PluginJobState;
  /** Whether the job's `done` event has arrived. */
  done: boolean;
  /** `window.repoDashboard.jobs.cancel`. Called only after the user confirms. */
  cancel: PluginJobsApi['cancel'];
  /** `window.repoDashboard.plugins.openLink`, for links in the summary and detail. */
  openLink: PluginsApi['openLink'];
}

export function DecisionBlock({
  pluginPath,
  jobId,
  decision,
  answer,
  cancellable,
  jobState,
  done,
  cancel,
  openLink,
}: DecisionBlockProps) {
  const store = useJobsStore();
  const state: JobsState = useSyncExternalStore(store?.subscribe ?? noStore, () => store?.getState() ?? initialJobsState);
  const [notes, setNotes] = useState('');
  const [confirming, setConfirming] = useState<string | null>(null);
  const cancelControl = useJobCancel({ pluginPath, jobId, state: jobState, done, cancel, decisionId: decision.id });
  const titleId = useId();
  const notesId = useId();

  const key = { pluginPath, jobId };
  const pending = isAnswerPending(state, key, decision.id);
  const error = answerFailureFor(state, key, decision.id);
  if (error?.kind === 'STALE') return <PluginErrorCard result={answerFailureCard(error)} />;

  const locked =
    store === null ||
    pending ||
    isAnswered(state, key, decision.id) ||
    cancelControl.cancelling ||
    latestOpenDecisionId(state, key) !== decision.id;
  const showCancel = cancellable && !cancelControl.stopped && showsDecisionCancel(state, key, decision.id);
  const discards = decision.discards ?? [];
  const requiresNotes = decision.requiresNotes ?? [];
  const notesMissing = notes.trim() === '';
  const blockedByNotes = (choice: string): boolean => requiresNotes.includes(choice) && notesMissing;
  const confirmOption = decision.options.find((option) => option.id === confirming);

  const send = (choice: string): void => {
    if (store === null) return;
    const sent = store.markAnswerSent(pluginPath, jobId, decision.id);
    if (sent === null) return;
    setConfirming(null);
    const time = new Date().toISOString();
    answer({ pluginPath, jobId, decisionId: decision.id, choice, notes }).then(
      (reply) => {
        store.answerReplied(pluginPath, jobId, sent, reply);
        if (reply.ok) store.answerAccepted(pluginPath, jobId, decision.id, { choice, notes, time });
      },
      () => store.answerReplied(pluginPath, jobId, sent, UNSENT),
    );
  };

  const press = (choice: string): void => {
    if (discards.includes(choice)) setConfirming(choice);
    else send(choice);
  };

  const detail = detailDocument(decision.detail);

  return (
    <section data-testid="decision" aria-labelledby={titleId} {...stylex.props(styles.decision)}>
      <h3 id={titleId} {...stylex.props(styles.title)}>
        {decision.title}
      </h3>
      <DocumentView markdown={decision.summary} openLink={openLink} />
      {detail !== null && (
        <>
          {detail.title !== undefined && <h4 {...stylex.props(styles.detailTitle)}>{detail.title}</h4>}
          <DocumentView markdown={detail.markdown} openLink={openLink} />
        </>
      )}
      <div {...stylex.props(styles.notesField)}>
        <label htmlFor={notesId} {...stylex.props(styles.notesLabel)}>
          Notes
        </label>
        <textarea
          id={notesId}
          value={notes}
          disabled={locked}
          onChange={(event) => setNotes(event.target.value)}
          {...stylex.props(controlStyles.focusRing, styles.notes)}
        />
      </div>
      <div role="group" aria-label="Options" {...stylex.props(styles.row)}>
        {decision.options.map((option, index) => {
          const disabled = locked || confirming !== null || cancelControl.confirming || blockedByNotes(option.id);
          return (
            <button
              key={option.id}
              type="button"
              disabled={disabled}
              onClick={() => press(option.id)}
              {...buttonProps(index === 0, disabled)}
            >
              {option.label}
            </button>
          );
        })}
      </div>
      {showCancel && <CancelControl control={cancelControl} disabled={locked || confirming !== null} />}
      {confirmOption !== undefined && !locked && (
        <div role="group" aria-label="Confirm discarding work" {...stylex.props(styles.confirm)}>
          <p {...stylex.props(styles.confirmText)}>
            {'This choice discards work: '}
            {confirmOption.label}
          </p>
          <div {...stylex.props(styles.row)}>
            <button
              type="button"
              disabled={blockedByNotes(confirmOption.id)}
              onClick={() => send(confirmOption.id)}
              {...buttonProps(true, blockedByNotes(confirmOption.id))}
            >
              Confirm
            </button>
            <button type="button" onClick={() => setConfirming(null)} {...buttonProps(false, false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {error !== null && <PluginErrorCard result={answerFailureCard(error)} />}
    </section>
  );
}
