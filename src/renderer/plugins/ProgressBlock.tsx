// A job's progress primitive: its phase, an optional fraction done, and its
// log in a box of fixed height (ADR-0058 clause 9). The phase, the lines and
// any failure message came from a plugin and are hostile, so they render only
// as React text children (ADR-0058 clauses 2 and 16); the failure message also
// goes in a `title` attribute, which React sets as plain text.

import * as stylex from '@stylexjs/stylex';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { CancelRequest, JobCallReply, PluginJobFailure, PluginJobState } from '../../shared/types';
import { controlStyles } from '../components/controlStyles';
import { isFinishedState, jobKey, useJobsStore } from '../store/jobsStore';

/** The most log lines the box shows; older ones drop off the top. */
export const LOG_LINES_KEPT = 200;

// How close to the bottom, in pixels, still counts as at the bottom. Browsers
// round scroll positions, so an exact match can miss by one.
const AT_BOTTOM_SLACK = 1;

const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-3)',
    minWidth: 0,
  },
  header: {
    alignItems: 'center',
    display: 'flex',
    gap: 'var(--space-4)',
    minWidth: 0,
  },
  phase: {
    color: 'var(--color-text)',
    flexGrow: 1,
    fontSize: 'var(--font-size-md)',
    fontWeight: 'var(--font-weight-semibold)',
    lineHeight: 'var(--line-height-tight)',
    margin: 0,
    minWidth: 0,
    overflowWrap: 'anywhere',
  },
  fraction: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-sm)',
    fontVariantNumeric: 'tabular-nums',
  },
  bar: {
    accentColor: 'var(--color-accent)',
    flexShrink: 0,
  },
  log: {
    backgroundColor: 'var(--color-surface)',
    borderColor: 'var(--color-border)',
    borderRadius: 'var(--radius-md)',
    borderStyle: 'solid',
    borderWidth: 1,
    boxSizing: 'border-box',
    color: 'var(--color-text)',
    fontFamily: 'var(--font-family-mono)',
    fontSize: 'var(--font-size-sm)',
    height: 'var(--progress-log-height)',
    lineHeight: 'var(--line-height-normal)',
    margin: 0,
    overflowY: 'auto',
    padding: 'var(--space-4)',
  },
  line: {
    display: 'block',
    // Keeps an empty line one line tall.
    minHeight: '1lh',
    overflowWrap: 'anywhere',
    whiteSpace: 'pre-wrap',
  },
  // One row whose height stays the same whether it holds Cancel, the
  // confirmation, Cancelling… or a failure (ADR-0019 clause 6).
  controls: {
    alignItems: 'center',
    display: 'flex',
    gap: 'var(--space-4)',
    height: 'var(--row-height-md)',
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
});

export interface ProgressBlockProps {
  pluginPath: string;
  jobId: string;
  phase: string;
  /** From 0 to 1; leave it out when the plugin sent none. */
  fraction?: number | undefined;
  /** Log lines, oldest first. Only the last `LOG_LINES_KEPT` render. */
  lines: readonly string[];
  /** Whether the job's action is declared `cancellable`. Cancel shows only when it is. */
  cancellable: boolean;
  /** The job's state as the app last saw it. */
  state: PluginJobState;
  /** Whether the job's `done` event has arrived. */
  done: boolean;
  /** `window.repoDashboard.jobs.cancel`. The block calls it only after the user confirms. */
  cancel: (request: CancelRequest) => Promise<JobCallReply>;
}

const noSubscribe = (): (() => void) => () => {};

function failureMessage(failure: PluginJobFailure): string {
  return failure.kind === 'FAILED' ? failure.error.message : failure.message;
}

export function ProgressBlock({
  pluginPath,
  jobId,
  phase,
  fraction,
  lines,
  cancellable,
  state,
  done,
  cancel,
}: ProgressBlockProps) {
  const store = useJobsStore();
  // The store keeps the flag across a remount of this block.
  const storeCancelling = useSyncExternalStore(
    store?.subscribe ?? noSubscribe,
    () => store?.getState().jobs.get(jobKey({ pluginPath, jobId }))?.cancelling ?? false,
  );
  const [confirming, setConfirming] = useState(false);
  const [requested, setRequested] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const stopped = done || isFinishedState(state);
  const cancelling = !stopped && (requested || storeCancelling || state === 'cancelling');

  const logRef = useRef<HTMLPreElement>(null);
  const atBottom = useRef(true);
  const kept = lines.slice(-LOG_LINES_KEPT);

  const onScroll = (): void => {
    const box = logRef.current;
    if (box === null) return;
    atBottom.current = box.scrollHeight - box.scrollTop - box.clientHeight <= AT_BOTTOM_SLACK;
  };

  // Runs before paint, so the user never sees the box a line short of the bottom.
  useLayoutEffect(() => {
    const box = logRef.current;
    if (box !== null && atBottom.current) box.scrollTop = box.scrollHeight;
  }, [lines]);

  // Moves focus back to Cancel when the user backs out of the confirmation,
  // so it doesn't fall to the page.
  const cancelButton = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  useEffect(() => {
    if (wasConfirming.current && !confirming) cancelButton.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);

  const confirmCancel = (): void => {
    setConfirming(false);
    setRequested(true);
    store?.markCancelling(pluginPath, jobId);
    cancel({ pluginPath, jobId }).then(
      (reply) => {
        store?.callReplied(pluginPath, jobId, reply);
        if (!reply.ok) setFailure(failureMessage(reply));
      },
      () => setFailure('The app could not reach the job.'),
    );
  };

  let controls = null;
  if (failure !== null && !stopped) {
    // A failed cancel re-enables nothing (ADR-0058 clause 15).
    controls = (
      <p role="alert" title={failure} {...stylex.props(styles.failure)}>
        Cancel failed: {failure}
      </p>
    );
  } else if (cancelling) {
    controls = (
      <p role="status" {...stylex.props(styles.note)}>
        Cancelling…
      </p>
    );
  } else if (confirming && !stopped) {
    controls = (
      <>
        <p {...stylex.props(styles.note)}>Cancel this job?</p>
        <button
          type="button"
          onClick={confirmCancel}
          {...stylex.props(controlStyles.button, controlStyles.primary, controlStyles.focusRing)}
        >
          Cancel job
        </button>
        <button
          type="button"
          autoFocus
          onClick={() => setConfirming(false)}
          {...stylex.props(controlStyles.button, controlStyles.focusRing)}
        >
          Keep running
        </button>
      </>
    );
  } else if (!stopped) {
    controls = (
      <button
        type="button"
        ref={cancelButton}
        onClick={() => setConfirming(true)}
        {...stylex.props(controlStyles.button, controlStyles.focusRing)}
      >
        Cancel
      </button>
    );
  }

  return (
    <div {...stylex.props(styles.root)}>
      <div {...stylex.props(styles.header)}>
        <p {...stylex.props(styles.phase)}>{phase}</p>
        {fraction !== undefined && (
          <>
            <span {...stylex.props(styles.fraction)}>{Math.round(fraction * 100)}%</span>
            <progress max={1} value={fraction} aria-label="Progress"{...stylex.props(styles.bar)} />
          </>
        )}
      </div>
      <pre ref={logRef} tabIndex={0} aria-label="Log" onScroll={onScroll} {...stylex.props(styles.log, controlStyles.focusRing)}>
        {kept.map((line, index) => (
          // Lines have no id of their own, so the key is the position.
          <span key={index} {...stylex.props(styles.line)}>
            {line}
          </span>
        ))}
      </pre>
      {cancellable && <div {...stylex.props(styles.controls)}>{controls}</div>}
    </div>
  );
}
