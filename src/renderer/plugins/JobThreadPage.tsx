// One job's page, which App shows in place of the repo list. It renders, in
// this order: a breadcrumb, then the page root. The root opens with one
// `PageHeader` holding the action's label, the line `on <repo>, started
// <time>` and a state badge (ADR-0071 clause 2), then one main block and the
// job's History (ADR-0064 clause 5). The main block is the open question while the job
// waits for an answer, its progress while it runs or cancels, and its outcome,
// summary and the `done` event's next steps once it finishes. A successful
// answer removes the question.
//
// On mount it calls `markJobOpened` once, so main stores when the user opened
// the job (ADR-0063 clause 6). A `STALE` reply means `jobs.json` no longer
// holds the job, and the page says so. It also calls `openJob` once, which
// reads the record and main's in-memory events and runs no plugin. The page
// never asks for events itself. It reports an unfinished job as on screen,
// which makes main's poller, the only caller of `events`, poll it more often
// (ADR-0057 clauses 7 and 9). It does that only after `markJobOpened` returned
// `OK`, and never for a finished job, so the page's own calls for a job that
// finished in an earlier session lead to no `events` call (ADR-0063 clause
// 8). A failed
// `openJob` reply, `STALE` included, shows an error card as the main block, so
// no job control is left to press (ADR-0058 clause 15).
//
// A job whose plugin is not enabled shows a Needs review badge. Its main
// block draws inside a disabled fieldset, with job calls and link opens that
// send nothing. The page still calls `markJobOpened`, the one write ADR-0063
// clause 9 allows with no version 1 plugin enabled, but calls neither
// `openJob` nor `setVisibleJobs` (ADR-0057 clauses 12 and 15).
//
// Every job id, state, event and record value came from a plugin and renders
// only as React text children or through the primitive components (ADR-0058
// clauses 2 and 16). The label also names the page root through
// `aria-label`, which React sets as plain text, and reaches `PageHeader` only
// as string props (ADR-0071 clause 12).

import * as stylex from '@stylexjs/stylex';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { BadgeTone } from '../../shared/pluginViews';
import type {
  JobCallReply,
  JobMarkOpenedResult,
  OpenJobResult,
  PluginAction,
  PluginJobState,
  PluginJobsApi,
  PluginRunResult,
  PluginsApi,
  PluginStatus,
  PluginStatusAction,
} from '../../shared/types';
import { Breadcrumb, type BreadcrumbPart } from '../components/Breadcrumb';
import { PageHeader } from '../components/patterns/PageHeader';
import { SectionHeading } from '../components/patterns/SectionHeading';
import {
  initialJobsState,
  isAnswered,
  isFinishedState,
  jobKey,
  jobOpened,
  useJobsStore,
  useReportVisibleJob,
  type JobEntry,
  type JobsState,
} from '../store/jobsStore';
import { jobRepoText } from '../views/JobRow';
import { Badge } from './Badge';
import { answerFailureCard, DecisionBlock } from './DecisionBlock';
import { JobHistory } from './JobHistory';
import { PluginActionRow, type PluginActionHandlers } from './PluginActionRow';
import { PluginErrorCard, type FailedPluginRunResult } from './PluginErrorCard';
import { ProgressBlock } from './ProgressBlock';

/** The app's own words for each job state. */
export const JOB_STATE_LABELS: Record<PluginJobState, string> = {
  running: 'Running',
  waiting: 'Waiting',
  cancelling: 'Cancelling',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

const STATE_TONES: Record<PluginJobState, BadgeTone> = {
  running: 'accent',
  waiting: 'warning',
  cancelling: 'neutral',
  done: 'success',
  failed: 'error',
  cancelled: 'neutral',
};

export const NEEDS_REVIEW_LABEL = 'Needs review';

export const QUESTION_HEADING = 'Waiting for your answer';

/** Shown in place of the main block when `markJobOpened` returns `STALE`. */
export const JOB_GONE_MESSAGE = 'This job is no longer recorded';

// Fixed text: it doesn't repeat the rejection, which may hold anything.
export const JOB_UNREACHABLE_MESSAGE = 'The app could not open the job.';

const UNREACHABLE: FailedPluginRunResult = { ok: false, kind: 'SPAWN', message: JOB_UNREACHABLE_MESSAGE, stderr: '' };

const NOT_SENT: JobCallReply = {
  ok: false,
  kind: 'NEEDS_REVIEW',
  message: 'The plugin is turned off, so the app sent nothing.',
};

// The calls a needing-review job's main block gets. The fieldset already
// disables every control; these make sure nothing reaches main even so.
const HELD_JOBS: Pick<PluginJobsApi, 'answer' | 'cancel'> = {
  answer: async () => NOT_SENT,
  cancel: async () => NOT_SENT,
};
const heldLink: PluginsApi['openLink'] = async () => ({ ok: false, reason: 'REFUSED' });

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

/** The page header's context line, `on <repo>, started <time>`. */
export function jobContextLine(shownRepo: string, startedAt: string): string {
  return `on ${shownRepo}, started ${shownStartTime(startedAt)}`;
}

/** What the main block draws from the events the store holds for one job. */
export interface JobProgressView {
  /** The latest progress phase and fraction, or `null` when no progress event arrived. */
  latest: { phase: string; fraction: number | undefined } | null;
  /** Every kept log line, oldest first. */
  lines: string[];
  /** Whether the job's `done` event has arrived. */
  done: boolean;
  /**
   * The next steps of the job's `done` event. Only main's in-memory events
   * carry them, never `jobs.json`, so a job that finished in an earlier
   * session has none.
   */
  nextSteps: PluginStatusAction[] | undefined;
}

/** Reads the entry's events in `seq` order, which the store keeps. */
export function jobProgress(entry: JobEntry): JobProgressView {
  let latest: JobProgressView['latest'] = null;
  const lines: string[] = [];
  let done = false;
  let nextSteps: PluginStatusAction[] | undefined;
  for (const event of entry.events) {
    if (event.kind === 'progress' && typeof event.phase === 'string') {
      latest = { phase: event.phase, fraction: typeof event.fraction === 'number' ? event.fraction : undefined };
    } else if (event.kind === 'log' && typeof event.line === 'string') {
      lines.push(event.line);
    } else if (event.kind === 'done') {
      done = true;
      nextSteps = event.nextSteps;
    }
  }
  return { latest, lines, done, nextSteps };
}

/** Reports the job as on screen while mounted. A component, so a list can report only some of its rows. */
export function ReportVisibleJob({ pluginPath, jobId }: { pluginPath: string; jobId: string }) {
  useReportVisibleJob(pluginPath, jobId);
  return null;
}

const styles = stylex.create({
  // Holds the breadcrumb and, after it, the page root.
  frame: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-group)',
    minWidth: 0,
  },
  // The header, the main block and History sit `--space-section` apart, and
  // none of them sets an outer margin (ADR-0070 clause 4).
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-section)',
    minWidth: 0,
  },
  main: {
    borderStyle: 'none',
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-5)',
    margin: 0,
    minWidth: 0,
    padding: 0,
  },
  panel: {
    backgroundColor: 'var(--color-surface-raised)',
    borderColor: 'var(--color-status-warning-fg)',
    borderRadius: 'var(--radius-lg)',
    borderStyle: 'solid',
    borderWidth: 1,
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-5)',
    minWidth: 0,
    padding: 'var(--space-6)',
  },
  outcome: {
    fontSize: 'var(--font-size-md)',
    fontWeight: 'var(--font-weight-semibold)',
    margin: 0,
  },
  summary: {
    margin: 0,
    overflowWrap: 'anywhere',
    whiteSpace: 'pre-wrap',
  },
  message: {
    color: 'var(--color-text-muted)',
    margin: 0,
  },
  history: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-group)',
    minWidth: 0,
  },
});

/** The view the page was opened from, which sets the breadcrumb's first part (ADR-0064 clause 7). */
export type JobPageOrigin = 'repos' | 'jobs';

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
  jobs: Pick<PluginJobsApi, 'openJob' | 'markJobOpened' | 'answer' | 'cancel' | 'runAction'>;
  /** `window.repoDashboard.plugins.openLink`. */
  openLink: PluginsApi['openLink'];
  /** Opens another job of the same plugin, from a next step's Open control. */
  onOpenJob(jobId: string): void;
  /**
   * Asks main for a page of the same plugin, for a next step's page target,
   * with the job's repo or `null`. Unless the reply is `STALE`, the caller
   * also shows the page.
   */
  openPage(pageId: string, repo: string | null): Promise<PluginRunResult<PluginStatus> | null>;
  origin: JobPageOrigin;
  /** The latest scan's name for a realpath, or `undefined` when the scan has none. */
  repoName(realpath: string): string | undefined;
  /** Shows the Repos view, from the breadcrumb. */
  onOpenRepos(): void;
  /** Shows the Jobs view, from the breadcrumb. */
  onOpenJobs(): void;
  /** Shows the repo page, on its Jobs tab when `jobsTab` is true, from the breadcrumb. */
  onOpenRepo(realpath: string, jobsTab: boolean): void;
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
  origin,
  repoName,
  onOpenRepos,
  onOpenJobs,
  onOpenRepo,
}: JobThreadPageProps) {
  const store = useJobsStore();
  const jobsState = useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.getState ?? noJobs);
  // `undefined` until `markJobOpened` replies; `null` when the call rejected.
  const [marked, setMarked] = useState<JobMarkOpenedResult | null | undefined>(undefined);
  // The reply, kept only to draw the job when no store holds it.
  const [opened, setOpened] = useState<OpenJobResult | null>(null);
  const [failure, setFailure] = useState<FailedPluginRunResult | null>(null);
  // StrictMode runs an effect twice on mount, and the refs survive that, so
  // the second run reuses the first call instead of starting another. App
  // keys the page by plugin path and job id, so the ids never change here.
  const markCall = useRef<Promise<JobMarkOpenedResult | null> | null>(null);
  const openCall = useRef<Promise<OpenJobResult | FailedPluginRunResult> | null>(null);

  useEffect(() => {
    markCall.current ??=
      store !== null
        ? store.markOpened(pluginPath, jobId, jobs.markJobOpened)
        : jobs.markJobOpened(pluginPath, jobId).catch(() => null);
    // Drops a reply that arrives after the page closed.
    let current = true;
    void markCall.current.then((reply) => {
      if (current) setMarked(reply);
    });
    return () => {
      current = false;
    };
  }, [jobs, pluginPath, jobId, store]);

  useEffect(() => {
    if (needsReview) return;
    openCall.current ??= jobs.openJob({ pluginPath, jobId }).catch(() => UNREACHABLE);
    let current = true;
    void openCall.current.then((reply) => {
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
  const gone = marked === 'STALE';
  const repo = entry?.job.repo ?? null;
  const shownRepo = jobRepoText(repo, repo === null ? undefined : repoName(repo));
  const view = entry === undefined ? null : jobProgress(entry);
  const finished = entry !== undefined && (isFinishedState(entry.job.state) || view!.done);
  const report = marked === 'OK' && !needsReview && entry !== undefined && !finished;

  // A repo job names its repo after the origin view, so either origin leads
  // back to the repo page (ADR-0064 clause 7). A no-repo job has no repo page.
  let crumbs: BreadcrumbPart[];
  if (repo === null) crumbs = [{ label: 'Jobs', onSelect: onOpenJobs }, { label }];
  else if (origin === 'repos') {
    crumbs = [
      { label: 'Repos', onSelect: onOpenRepos },
      { label: shownRepo, onSelect: () => onOpenRepo(repo, false) },
      { label: 'Jobs', onSelect: () => onOpenRepo(repo, true) },
      { label },
    ];
  } else {
    crumbs = [
      { label: 'Jobs', onSelect: onOpenJobs },
      { label: shownRepo, onSelect: () => onOpenRepo(repo, false) },
      { label },
    ];
  }

  let main = null;
  if (gone) {
    main = (
      <p role="status" {...stylex.props(styles.message)}>
        {JOB_GONE_MESSAGE}
      </p>
    );
  } else if (failure !== null) {
    main = <PluginErrorCard result={failure} />;
  } else if (entry !== undefined) {
    main = (
      <MainBlock
        entry={entry}
        view={view!}
        finished={finished}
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
    );
  }

  const badges =
    entry === undefined && !needsReview ? undefined : (
      <>
        {entry !== undefined && (
          <Badge
            primitive={{ type: 'badge', label: JOB_STATE_LABELS[entry.job.state], tone: STATE_TONES[entry.job.state] }}
          />
        )}
        {needsReview && <Badge primitive={{ type: 'badge', label: NEEDS_REVIEW_LABEL, tone: 'warning' }} />}
      </>
    );

  return (
    <div {...stylex.props(styles.frame)}>
      {report && <ReportVisibleJob pluginPath={pluginPath} jobId={jobId} />}
      <Breadcrumb parts={crumbs} />
      <section aria-label={label} {...stylex.props(styles.root)}>
        <PageHeader
          title={label}
          {...(entry !== undefined && { context: jobContextLine(shownRepo, entry.job.startedAt) })}
          {...(badges !== undefined && { actions: badges })}
        />
        {main}
        {!gone && failure === null && entry !== undefined && (
          <div data-testid="job-history" {...stylex.props(styles.history)}>
            <SectionHeading>History</SectionHeading>
            {/* The renderer holds no describe, so plugin entries show the fallback label. */}
            <JobHistory history={entry.job.history} describe={null} openLink={needsReview ? heldLink : openLink} />
          </div>
        )}
      </section>
    </div>
  );
}

interface MainBlockProps {
  entry: JobEntry;
  view: JobProgressView;
  finished: boolean;
  cancellable: boolean;
  needsReview: boolean;
  jobs: Pick<PluginJobsApi, 'answer' | 'cancel'>;
  openLink: PluginsApi['openLink'];
  handlers: PluginActionHandlers;
}

function MainBlock({ entry, view, finished, cancellable, needsReview, jobs, openLink, handlers }: MainBlockProps) {
  const store = useJobsStore();
  const jobsState = useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.getState ?? noJobs);
  const { pluginPath, jobId, state, outcome, summary, repo } = entry.job;
  const decision = entry.openDecision;
  const answered = decision !== null && isAnswered(jobsState, { pluginPath, jobId }, decision.id);

  let block;
  if (finished) {
    block = (
      <section aria-label="Result" {...stylex.props(styles.main)}>
        <p {...stylex.props(styles.outcome)}>{outcome === undefined ? JOB_STATE_LABELS[state] : outcomeLabel(outcome)}</p>
        {summary !== undefined && <p {...stylex.props(styles.summary)}>{summary}</p>}
        {/* A plugin that needs review gets no calls, so its next steps stay hidden. */}
        {!needsReview && (
          <PluginActionRow label="Next steps" variant="nextSteps" pluginPath={pluginPath} actions={view.nextSteps} repo={repo} handlers={handlers} />
        )}
      </section>
    );
  } else if (state === 'waiting' && decision !== null && !answered) {
    block = (
      <section aria-label={QUESTION_HEADING} {...stylex.props(styles.panel)}>
        <SectionHeading>{QUESTION_HEADING}</SectionHeading>
        <DecisionBlock
          pluginPath={pluginPath}
          jobId={jobId}
          decision={decision}
          answer={jobs.answer}
          cancellable={cancellable}
          jobState={state}
          done={view.done}
          cancel={jobs.cancel}
          openLink={openLink}
        />
      </section>
    );
  } else {
    // Running or cancelling. Also waiting, either with the answer accepted
    // until main's next push moves the job on, or with no decision known yet,
    // for example a record loaded before main pushed the decision it
    // recovered. Either way the page shows no question it can't answer, and
    // keeps Cancel when the action is cancellable.
    block = (
      <ProgressBlock
        pluginPath={pluginPath}
        jobId={jobId}
        phase={view.latest?.phase ?? JOB_STATE_LABELS[answered ? 'running' : state]}
        fraction={view.latest?.fraction}
        lines={view.lines}
        cancellable={cancellable}
        state={state}
        done={view.done}
        cancel={jobs.cancel}
      />
    );
  }

  return (
    <fieldset disabled={needsReview} data-testid="job-main" {...stylex.props(styles.main)}>
      {block}
    </fieldset>
  );
}
