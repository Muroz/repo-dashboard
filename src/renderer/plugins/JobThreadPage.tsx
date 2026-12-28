// One job's page, which App shows in place of the repo list. It builds the
// job's thread from the events the jobs store holds: each `message` event's
// message, each decision at its `seq` with the user's accepted answer, a
// progress block while the job runs, then the outcome and summary, and under
// them the `done` event's next steps as buttons (ADR-0062 clause 7). Above the thread it shows the record's action, input, state
// and start time, so a job with no events this session still shows what
// `jobs.json` holds (ADR-0056 clause 3).
//
// On mount it calls `openJob` once, which reads the record and main's
// in-memory events and runs no plugin. The page never asks for events itself;
// main's poller is the only caller of `events` (ADR-0057 clause 7). A failed
// reply, `STALE` included, shows an error card in place of the thread, so no
// job control is left to press (ADR-0058 clause 15).
//
// A job whose plugin is not enabled shows a Needs review badge. Its thread
// draws inside a disabled fieldset, with job calls and link opens that send
// nothing, and the page calls neither `openJob` nor `setVisibleJobs`
// (ADR-0057 clauses 12 and 15).
//
// Every job id, state, event and record value came from a plugin and renders
// only as React text children or through the primitive components (ADR-0058
// clauses 2 and 16). The start time also goes in a `dateTime` attribute,
// which React sets as plain text.

import * as stylex from '@stylexjs/stylex';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { ListPrimitive, ThreadMessage, ThreadPrimitive } from '../../shared/pluginViews';
import type {
  JobCallReply,
  OpenJobResult,
  PluginAction,
  PluginDecision,
  PluginJobState,
  PluginJobsApi,
  PluginRunResult,
  PluginsApi,
  PluginStatus,
  PluginStatusAction,
} from '../../shared/types';
import { controlStyles } from '../components/controlStyles';
import {
  initialJobsState,
  isDecision,
  isFinishedState,
  jobKey,
  jobOpened,
  useJobsStore,
  useReportVisibleJob,
  type AnsweredDecision,
  type JobEntry,
  type JobsState,
} from '../store/jobsStore';
import { Badge } from './Badge';
import { answerFailureCard } from './DecisionBlock';
import { PluginActionRow, type PluginActionHandlers } from './PluginActionRow';
import { PluginErrorCard, type FailedPluginRunResult } from './PluginErrorCard';
import type { PluginViewJob } from './PluginView';
import { ProgressBlock } from './ProgressBlock';
import { ThreadBlock } from './ThreadBlock';

/** The app's own words for each job state. */
export const JOB_STATE_LABELS: Record<PluginJobState, string> = {
  running: 'Running',
  waiting: 'Waiting',
  cancelling: 'Cancelling',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

export const NEEDS_REVIEW_LABEL = 'Needs review';

// Fixed text: it doesn't repeat the rejection, which may hold anything.
export const JOB_UNREACHABLE_MESSAGE = 'The app could not open the job.';

const UNREACHABLE: FailedPluginRunResult = { ok: false, kind: 'SPAWN', message: JOB_UNREACHABLE_MESSAGE, stderr: '' };

const NOT_SENT: JobCallReply = {
  ok: false,
  kind: 'NEEDS_REVIEW',
  message: 'The plugin is turned off, so the app sent nothing.',
};

// The calls a needing-review job's thread gets. The fieldset already disables
// every control; these make sure nothing reaches main even so.
const HELD_JOBS: PluginViewJob['jobs'] = {
  answer: async () => NOT_SENT,
  cancel: async () => NOT_SENT,
  message: async () => NOT_SENT,
};
const heldLink: PluginsApi['openLink'] = async () => ({ ok: false, reason: 'REFUSED' });

const isActive = (state: PluginJobState): boolean => state === 'running' || state === 'cancelling';

/** The label of the action that started the job, or its id when the plugin no longer declares it. */
export function actionLabel(actions: readonly PluginAction[] | undefined, actionId: string): string {
  return actions?.find((action) => action.id === actionId)?.label ?? actionId;
}

/** The app's word for a `done` event's outcome when it names a job state, or the outcome as the plugin gave it. */
export function outcomeLabel(outcome: string): string {
  return Object.hasOwn(JOB_STATE_LABELS, outcome) ? JOB_STATE_LABELS[outcome as PluginJobState] : outcome;
}

/** The time in the user's locale, or the stored string as it is when it is not a date. */
export function shownStartTime(time: string): string {
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? time : date.toLocaleString();
}

/** What the page draws from one job entry. */
export interface JobThreadView {
  thread: ThreadPrimitive;
  /**
   * The latest progress event and every kept log line, or `null` when the job
   * is not running or cancelling, or its `done` event has arrived.
   */
  progress: { phase: string; fraction: number | undefined; lines: string[] } | null;
  /** Whether the job's `done` event has arrived. */
  done: boolean;
  /**
   * The next steps of the job's `done` event. Only main's in-memory events
   * carry them, never `jobs.json`, so a job that finished in an earlier
   * session has none.
   */
  nextSteps: PluginStatusAction[] | undefined;
}

// Main checked the event against the version 1 schema; this shallow check only
// skips a message that would break ThreadBlock.
function threadMessage(value: unknown): ThreadMessage | null {
  if (typeof value !== 'object' || value === null) return null;
  const { id, from, time, body } = value as Record<string, unknown>;
  if (typeof id !== 'string' || (from !== 'plugin' && from !== 'user') || typeof time !== 'string' || !Array.isArray(body)) {
    return null;
  }
  return { id, from, time, body };
}

/** The user's answer as a user message: the chosen option's label, with the notes as its detail. */
function answerMessage(id: string, { label, answer }: AnsweredDecision): ThreadMessage {
  const notes = answer.notes.trim();
  const body: ListPrimitive = {
    type: 'list',
    groups: [{ items: [notes === '' ? { title: label } : { title: label, detail: answer.notes }] }],
  };
  return { id, from: 'user', time: answer.time, body: [body] };
}

/**
 * The job's thread, built from the entry's events in `seq` order, which the
 * store keeps. The thread id is the job id. The open decision, when no event
 * in the entry holds it, comes last: main recovered it from a `status` result.
 * An answer to a decision event shows under that event. An answer to the
 * recovered decision shows under it while it is drawn; otherwise it shows as
 * its own message before every event that arrived after main accepted it, so
 * a later event with the same decision id never looks answered.
 */
export function buildJobThread(entry: JobEntry): JobThreadView {
  const messages: ThreadMessage[] = [];
  const eventDecisionIds = new Set(
    entry.events.flatMap((event) => (event.kind === 'decision' && isDecision(event.decision) ? [event.decision.id] : [])),
  );
  const open = entry.openDecision;
  const recovered = open !== null && !eventDecisionIds.has(open.id) ? open : null;
  // Answers to a recovered decision, drawn on their own as the events pass them.
  let unplaced = entry.answers.filter((held) => held.seq === null && held.decisionId !== recovered?.id);
  const placeBefore = (seq: number): void => {
    for (const held of unplaced) {
      if (held.afterSeq === null || held.afterSeq < seq) messages.push(answerMessage(`answer:open:${held.decisionId}`, held));
    }
    unplaced = unplaced.filter((held) => held.afterSeq !== null && held.afterSeq >= seq);
  };
  // `seq` is `null` for the recovered decision, which has no event.
  const addDecision = (decision: PluginDecision, time: string, seq: number | null): void => {
    const at = seq === null ? 'open' : String(seq);
    messages.push({ id: `decision:${at}`, from: 'plugin', time, body: [decision] });
    const held = entry.answers.find((answer) => answer.decisionId === decision.id && answer.seq === seq);
    if (held !== undefined) messages.push(answerMessage(seq === null ? `answer:open:${decision.id}` : `answer:${at}`, held));
  };

  let phase: string | null = null;
  let fraction: number | undefined;
  const lines: string[] = [];
  let done = false;
  let nextSteps: PluginStatusAction[] | undefined;
  for (const event of entry.events) {
    placeBefore(event.seq);
    switch (event.kind) {
      case 'message': {
        const message = threadMessage(event.message);
        if (message !== null) messages.push(message);
        break;
      }
      case 'decision':
        if (isDecision(event.decision)) addDecision(event.decision, event.time, event.seq);
        break;
      case 'progress':
        if (typeof event.phase === 'string') {
          phase = event.phase;
          fraction = typeof event.fraction === 'number' ? event.fraction : undefined;
        }
        break;
      case 'log':
        if (typeof event.line === 'string') lines.push(event.line);
        break;
      case 'done':
        done = true;
        nextSteps = event.nextSteps;
        break;
    }
  }
  placeBefore(Infinity);
  // A recovered decision carries no time of its own, so its time is empty.
  if (recovered !== null) addDecision(recovered, '', null);

  const { state, jobId } = entry.job;
  return {
    thread: { type: 'thread', id: jobId, acceptsText: false, messages },
    progress: isActive(state) && !done ? { phase: phase ?? JOB_STATE_LABELS[state], fraction, lines } : null,
    done,
    nextSteps,
  };
}

/** Reports the job as on screen while mounted. A component, so a list can report only some of its rows. */
export function ReportVisibleJob({ pluginPath, jobId }: { pluginPath: string; jobId: string }) {
  useReportVisibleJob(pluginPath, jobId);
  return null;
}

const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-6)',
    minWidth: 0,
  },
  header: {
    alignItems: 'center',
    display: 'flex',
    gap: 'var(--space-5)',
    minWidth: 0,
  },
  title: {
    fontSize: 'var(--font-size-lg)',
    fontWeight: 'var(--font-weight-semibold)',
    lineHeight: 'var(--line-height-tight)',
    margin: 0,
    minWidth: 0,
    overflowWrap: 'anywhere',
  },
  back: {
    flexShrink: 0,
  },
  fields: {
    columnGap: 'var(--space-5)',
    display: 'grid',
    gridTemplateColumns: 'auto 1fr',
    margin: 0,
    rowGap: 'var(--space-2)',
  },
  label: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-sm)',
  },
  value: {
    margin: 0,
    minWidth: 0,
    overflowWrap: 'anywhere',
  },
  input: {
    fontFamily: 'var(--font-family-mono)',
    fontSize: 'var(--font-size-sm)',
    whiteSpace: 'pre-wrap',
  },
  thread: {
    borderStyle: 'none',
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-6)',
    margin: 0,
    minWidth: 0,
    padding: 0,
  },
  summary: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-2)',
    minWidth: 0,
  },
  summaryTitle: {
    fontSize: 'var(--font-size-md)',
    fontWeight: 'var(--font-weight-semibold)',
    margin: 0,
  },
  summaryText: {
    margin: 0,
    overflowWrap: 'anywhere',
    whiteSpace: 'pre-wrap',
  },
});

export interface JobThreadPageProps {
  pluginPath: string;
  jobId: string;
  /**
   * The actions the plugin declares, for the job's label and whether it can be
   * cancelled. `undefined` when the plugin store holds none for the plugin,
   * for example because it is not enabled.
   */
  actions: readonly PluginAction[] | undefined;
  /** True when the job's plugin is not enabled (ADR-0056 clause 6). */
  needsReview: boolean;
  /** `window.repoDashboard.jobs`. */
  jobs: Pick<PluginJobsApi, 'openJob' | 'answer' | 'cancel' | 'message' | 'runAction'>;
  /** `window.repoDashboard.plugins.openLink`. */
  openLink: PluginsApi['openLink'];
  /** Opens another job of the same plugin, from a next step's Open control. */
  onOpenJob(jobId: string): void;
  /**
   * Asks main for a page of the same plugin, for a next step's page target,
   * with the job's repo or `null`. Unless the reply is `STALE`, the caller
   * also shows the page.
   */
  openPage(pageId: string, repo: string | null): Promise<PluginRunResult<PluginStatus>>;
  onBack(): void;
}

const noSubscribe = (): (() => void) => () => {};
const noJobs = (): JobsState => initialJobsState;

export function JobThreadPage({
  pluginPath,
  jobId,
  actions,
  needsReview,
  jobs,
  openLink,
  onOpenJob,
  openPage,
  onBack,
}: JobThreadPageProps) {
  const titleId = useId();
  const store = useJobsStore();
  const jobsState = useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.getState ?? noJobs);
  // The reply, kept only to draw the job when no store holds it.
  const [opened, setOpened] = useState<OpenJobResult | null>(null);
  const [failure, setFailure] = useState<FailedPluginRunResult | null>(null);
  // StrictMode runs an effect twice on mount, and the ref survives that, so
  // the second run reuses the first call instead of starting another. App
  // keys the page by plugin path and job id, so the ids never change here.
  const call = useRef<Promise<OpenJobResult | FailedPluginRunResult> | null>(null);

  useEffect(() => {
    if (needsReview) return;
    call.current ??= jobs.openJob({ pluginPath, jobId }).catch(() => UNREACHABLE);
    // Drops an answer that arrives after the page closed.
    let current = true;
    void call.current.then((reply) => {
      if (!current) return;
      if (!reply.ok) {
        setFailure('stderr' in reply ? reply : answerFailureCard(reply));
        return;
      }
      store?.jobOpened(reply);
      setOpened(reply);
    });
    return () => {
      current = false;
    };
  }, [needsReview, jobs, pluginPath, jobId, store]);

  const key = jobKey({ pluginPath, jobId });
  const entry =
    jobsState.jobs.get(key) ?? (opened !== null ? jobOpened(initialJobsState, opened).jobs.get(key) : undefined);
  const label = entry === undefined ? jobId : actionLabel(actions, entry.job.actionId);

  return (
    <section aria-labelledby={titleId} {...stylex.props(styles.root)}>
      {!needsReview && <ReportVisibleJob pluginPath={pluginPath} jobId={jobId} />}
      <header {...stylex.props(styles.header)}>
        <button type="button" onClick={onBack} {...stylex.props(controlStyles.button, controlStyles.focusRing, styles.back)}>
          Back
        </button>
        <h2 id={titleId} {...stylex.props(styles.title)}>
          {label}
        </h2>
        {needsReview && <Badge primitive={{ type: 'badge', label: NEEDS_REVIEW_LABEL, tone: 'warning' }} />}
      </header>
      {entry !== undefined && <RecordFields entry={entry} label={label} />}
      {failure !== null ? (
        <PluginErrorCard result={failure} />
      ) : (
        entry !== undefined && (
          <JobThread
            entry={entry}
            cancellable={actions?.find((action) => action.id === entry.job.actionId)?.cancellable === true}
            needsReview={needsReview}
            jobs={needsReview ? HELD_JOBS : jobs}
            openLink={needsReview ? heldLink : openLink}
            handlers={{
              declared: actions,
              runAction: jobs.runAction,
              onOpenJob,
              openPage: (pageId) => openPage(pageId, entry.job.repo),
            }}
          />
        )
      )}
    </section>
  );
}

function RecordFields({ entry, label }: { entry: JobEntry; label: string }) {
  const { job } = entry;
  return (
    <dl aria-label="Job record" {...stylex.props(styles.fields)}>
      <dt {...stylex.props(styles.label)}>Action</dt>
      <dd {...stylex.props(styles.value)}>{label}</dd>
      <dt {...stylex.props(styles.label)}>Input</dt>
      <dd {...stylex.props(styles.value, styles.input)}>{JSON.stringify(job.input)}</dd>
      <dt {...stylex.props(styles.label)}>State</dt>
      <dd {...stylex.props(styles.value)}>{JOB_STATE_LABELS[job.state]}</dd>
      <dt {...stylex.props(styles.label)}>Started</dt>
      <dd {...stylex.props(styles.value)}>
        <time dateTime={job.startedAt}>{shownStartTime(job.startedAt)}</time>
      </dd>
    </dl>
  );
}

interface JobThreadProps {
  entry: JobEntry;
  cancellable: boolean;
  needsReview: boolean;
  jobs: PluginViewJob['jobs'];
  openLink: PluginsApi['openLink'];
  handlers: PluginActionHandlers;
}

function JobThread({ entry, cancellable, needsReview, jobs, openLink, handlers }: JobThreadProps) {
  const { thread, progress, done, nextSteps } = buildJobThread(entry);
  const { pluginPath, jobId, state, outcome, summary, repo } = entry.job;
  const job: PluginViewJob = { pluginPath, jobId, state, done, cancellable, jobs, openLink };
  const finished = isFinishedState(state) || done;
  return (
    <>
      <fieldset disabled={needsReview} {...stylex.props(styles.thread)}>
        <ThreadBlock thread={thread} job={job} />
        {progress !== null && (
          <ProgressBlock
            pluginPath={pluginPath}
            jobId={jobId}
            phase={progress.phase}
            fraction={progress.fraction}
            lines={progress.lines}
            cancellable={cancellable}
            state={state}
            done={done}
            cancel={jobs.cancel}
          />
        )}
      </fieldset>
      {finished && (outcome !== undefined || summary !== undefined) && (
        <section aria-label="Outcome" {...stylex.props(styles.summary)}>
          {outcome !== undefined && (
            <p {...stylex.props(styles.summaryTitle)}>{outcomeLabel(outcome)}</p>
          )}
          {summary !== undefined && <p {...stylex.props(styles.summaryText)}>{summary}</p>}
        </section>
      )}
      {/* A plugin that needs review gets no calls, so its next steps stay hidden. */}
      {!needsReview && (
        <PluginActionRow label="Next steps" pluginPath={pluginPath} actions={nextSteps} repo={repo} handlers={handlers} />
      )}
    </>
  );
}
