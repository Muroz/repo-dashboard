// The one cancel path for a job (ADR-0058 clause 8). The progress block and a
// waiting job's open decision both use it, so both ask the same confirmation,
// send the same `jobs.cancel` call by plugin path and job id (clause 15), and
// show the job as cancelling until its `done` event or a finished state.
//
// The jobs store keeps the cancelling flag, so a remounted control still shows
// Cancelling…. A failed reply, `STALE` and `REFUSED` included, shows as a
// one-line error card inside the row, and nothing re-enables (clause 15). The
// failure message came from main or a plugin, so it renders only as a text
// child and in a `title` attribute, which React sets as plain text.

import * as stylex from '@stylexjs/stylex';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { CancelRequest, JobCallReply, PluginJobState } from '../../shared/types';
import { controlStyles } from '../components/controlStyles';
import { isFinishedState, jobKey, useJobsStore } from '../store/jobsStore';
import { answerFailureCard, PluginErrorCard, type FailedPluginRunResult } from './PluginErrorCard';

// Fixed text: it doesn't repeat the rejection, which may hold anything.
export const CANCEL_UNREACHABLE_MESSAGE = 'The app could not reach the job.';

const styles = stylex.create({
  // One row whose height stays the same whether it holds Cancel, the
  // confirmation, Cancelling… or a failure (ADR-0019 clauses 3 and 5).
  row: {
    alignItems: 'center',
    display: 'flex',
    gap: 'var(--space-4)',
    height: 'var(--job-cancel-row-height)',
    minWidth: 0,
  },
  note: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-sm)',
    margin: 0,
  },
  failure: {
    color: 'var(--color-status-error-fg)',
    fontSize: 'var(--font-size-sm)',
    margin: 0,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  card: {
    flexGrow: 1,
    height: '100%',
    minWidth: 0,
  },
});

export interface JobCancelOptions {
  pluginPath: string;
  jobId: string;
  /** The job's state as the app last saw it. */
  state: PluginJobState;
  /** Whether the job's `done` event has arrived. */
  done: boolean;
  /** `window.repoDashboard.jobs.cancel`. Called only after the user confirms. */
  cancel: (request: CancelRequest) => Promise<JobCallReply>;
  /** The decision the control sits at, which the store records with the cancel. */
  decisionId?: string | undefined;
}

export interface JobCancel {
  /** The job finished or its `done` event arrived. */
  stopped: boolean;
  /**
   * The user confirmed a cancel, this session's store holds the job as
   * cancelling, or main reports the `cancelling` state, and the job has not
   * stopped. It stays true after a failed cancel.
   */
  cancelling: boolean;
  /** The confirmation is open. */
  confirming: boolean;
  /**
   * The failed reply as an error card, the fixed message when the call itself
   * rejected, or `null`.
   */
  failure: FailedPluginRunResult | string | null;
  /** Opens the confirmation. */
  ask(): void;
  /** Closes the confirmation and sends nothing. */
  back(): void;
  /** Sends the cancel. */
  confirm(): void;
}

const noSubscribe = (): (() => void) => () => {};

export function useJobCancel({ pluginPath, jobId, state, done, cancel, decisionId }: JobCancelOptions): JobCancel {
  const store = useJobsStore();
  const storeCancelling = useSyncExternalStore(
    store?.subscribe ?? noSubscribe,
    () => store?.getState().jobs.get(jobKey({ pluginPath, jobId }))?.cancelling ?? false,
  );
  const [confirming, setConfirming] = useState(false);
  const [requested, setRequested] = useState(false);
  const [failure, setFailure] = useState<FailedPluginRunResult | string | null>(null);

  const stopped = done || isFinishedState(state);
  return {
    stopped,
    cancelling: !stopped && (requested || storeCancelling || state === 'cancelling'),
    confirming,
    failure,
    ask: () => setConfirming(true),
    back: () => setConfirming(false),
    confirm: () => {
      setConfirming(false);
      setRequested(true);
      store?.markCancelling(pluginPath, jobId, decisionId);
      cancel({ pluginPath, jobId }).then(
        (reply) => {
          store?.callReplied(pluginPath, jobId, reply);
          if (!reply.ok) setFailure(answerFailureCard(reply));
        },
        () => setFailure(CANCEL_UNREACHABLE_MESSAGE),
      );
    },
  };
}

export interface CancelControlProps {
  control: JobCancel;
  /** Disables the Cancel button, for example while the decision has an answer in flight. */
  disabled?: boolean;
}

/** The cancel row: Cancel, its confirmation, Cancelling… or the failure, in one fixed-height row. */
export function CancelControl({ control, disabled = false }: CancelControlProps) {
  const { stopped, cancelling, confirming, failure } = control;

  // Moves focus back to Cancel when the user backs out of the confirmation,
  // so it doesn't fall to the page.
  const cancelButton = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  useEffect(() => {
    if (wasConfirming.current && !confirming) cancelButton.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);

  let content = null;
  if (typeof failure === 'object' && failure !== null && !stopped) {
    content = (
      <div role="alert" {...stylex.props(styles.card)}>
        <PluginErrorCard oneLine result={failure} />
      </div>
    );
  } else if (typeof failure === 'string' && !stopped) {
    content = (
      <p role="alert" title={failure} {...stylex.props(styles.failure)}>
        Cancel failed: {failure}
      </p>
    );
  } else if (cancelling) {
    content = (
      <p role="status" {...stylex.props(styles.note)}>
        Cancelling…
      </p>
    );
  } else if (confirming && !stopped) {
    content = (
      <>
        <p {...stylex.props(styles.note)}>Cancel this job?</p>
        <button
          type="button"
          onClick={control.confirm}
          {...stylex.props(controlStyles.button, controlStyles.primary, controlStyles.focusRing)}
        >
          Cancel job
        </button>
        <button
          type="button"
          autoFocus
          onClick={control.back}
          {...stylex.props(controlStyles.button, controlStyles.focusRing)}
        >
          Keep running
        </button>
      </>
    );
  } else if (!stopped) {
    content = (
      <button
        type="button"
        ref={cancelButton}
        disabled={disabled}
        onClick={control.ask}
        {...stylex.props(controlStyles.button, controlStyles.focusRing)}
      >
        Cancel
      </button>
    );
  }

  return <div {...stylex.props(styles.row)}>{content}</div>;
}
