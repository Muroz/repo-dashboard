// A card's `repo.card` slot (ADR-0049 clauses 9 and 10). It shows the first
// plugin that applies to the repo, in settings order: its badge, at most two
// actions, and a +N button that lists the other plugins in a dialog. An action
// opens one of that plugin's pages, or, with a `{ run }` target, starts one of
// its declared actions through `PluginActionButton` (ADR-0058 clause 3). A
// repo with a job record also gets a Jobs control that opens the repo page on
// its Jobs tab. A
// job on the repo that waits at a decision, from any enabled plugin, takes the
// slot ahead of every badge, and the plugins and other waiting jobs go behind
// +N (ADR-0058 clause 12). The slot's height comes from
// `--plugin-card-slot-height` in every state, and
// every dialog is an overlay, so nothing in the slot changes the card's
// height. Every plugin string renders as a React text child or a `title` or
// `aria-label` attribute, never as markup (ADR-0049 clauses 2, 3 and 16).

import * as Dialog from '@radix-ui/react-dialog';
import * as stylex from '@stylexjs/stylex';
import { createContext, Fragment, useContext, useSyncExternalStore, type ReactNode } from 'react';
import type { BadgePrimitive } from '../../shared/pluginViews';
import type { PluginJobsApi, PluginStatus } from '../../shared/types';
import { controlStyles } from '../components/controlStyles';
import { dialogStyles } from '../components/dialogStyles';
import { formatRelative } from '../components/repoCard/format';
import { useOpenRepoPage } from '../components/repoCard/repoPageNav';
import { rowStyles } from '../components/rowLayout';
import { PluginCardSlotSkeleton } from '../components/skeletons/PluginCardSlotSkeleton';
import { selectRunningJobKeys, selectWaitingJobs, type WaitingJob } from '../selectors/jobList';
import { initialJobsState, jobKey, useJobsStore, type JobsState } from '../store/jobsStore';
import { hasCardSlot, resultKey, type IncomingCardResult, type PluginState } from '../store/pluginStore';
import { Badge } from './Badge';
import { actionLabel, ReportVisibleJob } from './JobThreadPage';
import { PluginActionButton } from './PluginActionButton';
import { PLUGIN_ERROR_TITLES, PluginErrorCard, type FailedPluginRunResult } from './PluginErrorCard';
import { PLUGIN_TONE_COLORS } from './tones';

/** What every card's slot reads: the plugin store's state and the handler that opens a plugin page. */
export interface PluginCardContextValue {
  state: PluginState;
  /**
   * Opens the page `pageId` of the plugin at `pluginPath`. App opens a
   * `repo.page` for `repoRealpath`, and a `nav.page` with no repo. The slot
   * only names the page; App shows it and calls main.
   */
  openPage(pluginPath: string, pageId: string, repoRealpath: string): void;
  /**
   * Starts a `{ run }` card action as a job. Without it, the slot leaves run
   * actions out.
   */
  runAction?: PluginJobsApi['runAction'];
  /** Opens the job `jobId` of the plugin at `pluginPath`, from an action's Open control. */
  openJob?(pluginPath: string, jobId: string): void;
}

const PluginCardContext = createContext<PluginCardContextValue | null>(null);

/** Gives every `RepoCard` below it the plugin store and `openPage`. With no provider, cards have no slot. */
export const PluginCardProvider = PluginCardContext.Provider;

/** Most actions the slot shows; the rest stay hidden (ADR-0049 clause 9). */
export const MAX_SLOT_ACTIONS = 2;

export const NEEDS_REVIEW_RESULT: FailedPluginRunResult = {
  ok: false,
  kind: 'NEEDS_REVIEW',
  message: 'A plugin file changed or went missing since you approved it, so the app turned the plugin off.',
  stderr: '',
};

/**
 * A plugin the slot can show for one repo. `result` is `null` for a plugin
 * that a hash change disabled this session.
 */
export interface SlotPlugin {
  pluginPath: string;
  result: IncomingCardResult | null;
}

/**
 * The plugins that apply to the repo, in settings order. Main runs a
 * `repo.card` view only for a repo its `when` rule matches (ADR-0049 clause
 * 13), so a plugin applies when the store holds a result of one of its card
 * views for the repo. A plugin awaiting review applies to every repo, so each
 * card keeps showing the `NEEDS_REVIEW` card until the next launch (ADR-0049
 * clause 10).
 */
export function applicablePlugins(state: PluginState, repoRealpath: string): SlotPlugin[] {
  const plugins: SlotPlugin[] = [];
  for (const [pluginPath, contributions] of state.contributions) {
    const cards = contributions.filter((c) => c.kind === 'repo.card');
    if (cards.length === 0) continue;
    if (state.needsReview.has(pluginPath)) {
      plugins.push({ pluginPath, result: null });
      continue;
    }
    const result = cards
      .map((c) => (c.view === undefined ? undefined : state.results.get(resultKey({ pluginPath, viewId: c.view, repoRealpath }))))
      .find((found) => found !== undefined);
    if (result !== undefined) plugins.push({ pluginPath, result });
  }
  return plugins;
}

/**
 * The first badge among a result's primitives. Main checked the result against
 * the schema, but `Badge` throws on a tone outside the five, so this checks
 * the label and tone again rather than break the card.
 */
export function firstBadge(primitives: readonly unknown[]): BadgePrimitive | undefined {
  for (const primitive of primitives) {
    if (typeof primitive !== 'object' || primitive === null) continue;
    const { type, label, tone } = primitive as Record<string, unknown>;
    if (type === 'badge' && typeof label === 'string' && typeof tone === 'string' && Object.hasOwn(PLUGIN_TONE_COLORS, tone)) {
      return primitive as BadgePrimitive;
    }
  }
  return undefined;
}

const styles = stylex.create({
  slot: {
    alignItems: 'center',
    display: 'flex',
    flexShrink: 0,
    gap: 'var(--space-4)',
    height: 'var(--plugin-card-slot-height)',
    minWidth: 0,
    overflow: 'hidden',
  },
  main: {
    flexBasis: 0,
    flexGrow: 1,
    height: '100%',
    minWidth: 0,
  },
  content: {
    height: '100%',
  },
  age: {
    color: 'var(--color-text-muted)',
    flexShrink: 0,
    fontSize: 'var(--font-size-sm)',
  },
  action: {
    flexShrink: 1,
    fontSize: 'var(--font-size-sm)',
    maxWidth: 'max-content',
  },
  more: {
    flexShrink: 0,
    fontSize: 'var(--font-size-sm)',
    paddingInline: 'var(--space-2)',
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-4)',
    listStyle: 'none',
    margin: 0,
    minHeight: 0,
    overflowY: 'auto',
    padding: 0,
  },
  path: {
    color: 'var(--color-text-muted)',
    fontFamily: 'var(--font-family-mono)',
    fontSize: 'var(--font-size-xs)',
  },
  muted: {
    color: 'var(--color-text-muted)',
  },
});

/** The link look of a slot action, page or run alike. */
const actionStyle = [controlStyles.link, rowStyles.truncate, styles.action];

export interface PluginCardSlotProps {
  repoRealpath: string;
  /** True while the repo has no details yet. With no plugin result either, the slot shows a skeleton. */
  loading: boolean;
  /** The clock for a cached result's age. */
  now: Date;
}

const noSubscribe = (): (() => void) => () => {};
const noJobs = (): JobsState => initialJobsState;

/** Whether the jobs store holds a record on the repo, from any plugin, enabled or not. */
function repoHasJobs(jobs: JobsState, repoRealpath: string): boolean {
  for (const { job } of jobs.jobs.values()) if (job.repo === repoRealpath) return true;
  return false;
}

/**
 * Renders no slot unless an enabled plugin declares `repo.card`, a plugin
 * with one awaits review after a hash change (ADR-0049 clauses 9 and 10), an
 * enabled plugin's job on the repo waits at a decision, or the slot has
 * a `RepoPageNavProvider` above it and the repo has a job record. A record keeps the slot even when its plugin is
 * disabled, so the job stays reachable and shows as needing review (ADR-0057
 * clause 15). With or without a slot, it reports the repo's running jobs of
 * enabled plugins as visible while mounted.
 */
export function PluginCardSlot(props: PluginCardSlotProps) {
  const context = useContext(PluginCardContext);
  const store = useJobsStore();
  const jobs = useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.getState ?? noJobs);
  const openRepoPage = useOpenRepoPage();
  if (context === null) return null;
  const { repoRealpath } = props;
  const openJobs = openRepoPage === null ? null : () => openRepoPage(repoRealpath, { kind: 'jobs' });
  const showJobs = openJobs !== null && repoHasJobs(jobs, repoRealpath);
  const waiting = selectWaitingJobs(jobs, context.state, repoRealpath);
  // While the card is mounted, main polls the repo's running jobs every second (ADR-0057 clause 9).
  const reports = selectRunningJobKeys(jobs, context.state, repoRealpath).map((key) => (
    <ReportVisibleJob key={jobKey(key)} pluginPath={key.pluginPath} jobId={key.jobId} />
  ));
  const showSlot = showJobs || waiting.length > 0 || hasCardSlot(context.state);
  return (
    <>
      {reports}
      {showSlot && <SlotContent {...props} context={context} openJobs={showJobs ? openJobs : null} waiting={waiting} />}
    </>
  );
}

function SlotContent({
  repoRealpath,
  loading,
  now,
  context,
  openJobs,
  waiting,
}: PluginCardSlotProps & {
  context: PluginCardContextValue;
  /** Opens the repo page on its Jobs tab; `null` leaves the Jobs control out. */
  openJobs: (() => void) | null;
  waiting: readonly WaitingJob[];
}) {
  const plugins = applicablePlugins(context.state, repoRealpath);
  const [winner, ...otherWaiting] = waiting;
  // A waiting job goes ahead of every status badge, so then every plugin counts in +N.
  const first = winner === undefined ? plugins[0] : undefined;
  const others = winner === undefined ? plugins.slice(1) : plugins;

  let content;
  if (winner !== undefined) {
    content = <WaitingRow waiting={winner} actions={context.state.actions} openJob={context.openJob} />;
  } else if (first === undefined) {
    content = loading ? <PluginCardSlotSkeleton /> : null;
  } else if (first.result === null) {
    content = <PluginErrorCard oneLine result={NEEDS_REVIEW_RESULT} />;
  } else if (!first.result.result.ok) {
    content = <PluginErrorCard oneLine result={first.result.result} />;
  } else {
    const { pluginPath } = first;
    content = (
      <SlotRow
        result={first.result}
        status={first.result.result.value}
        now={now}
        onOpen={(pageId) => context.openPage(pluginPath, pageId, repoRealpath)}
        runAction={(target, label) => {
          const { runAction, openJob } = context;
          const declared = context.state.actions.get(pluginPath)?.find((action) => action.id === target);
          // Main checked the target against the latest `describe`; a plugin
          // re-described since then may no longer declare it.
          if (runAction === undefined || declared === undefined) return null;
          return (
            <PluginActionButton
              pluginPath={pluginPath}
              action={declared}
              buttonLabel={label}
              repo={repoRealpath}
              runAction={runAction}
              onOpenJob={(jobId) => openJob?.(pluginPath, jobId)}
              buttonStyle={actionStyle}
            />
          );
        }}
      />
    );
  }

  return (
    <div data-testid="plugin-card-slot" {...stylex.props(styles.slot)}>
      <div {...stylex.props(styles.main)}>{content}</div>
      {others.length + otherWaiting.length > 0 && (
        <MorePlugins plugins={others} waiting={otherWaiting} actions={context.state.actions} openJob={context.openJob} />
      )}
      {openJobs !== null && (
        <button
          type="button"
          onClick={openJobs}
          {...stylex.props(controlStyles.quiet, controlStyles.link, controlStyles.focusRing, styles.more)}
        >
          Jobs
        </button>
      )}
    </div>
  );
}

function SlotRow({
  result,
  status,
  now,
  onOpen,
  runAction,
}: {
  result: IncomingCardResult;
  status: PluginStatus;
  now: Date;
  onOpen(pageId: string): void;
  /** The control for a `{ run }` action, which shows the card action's label, or `null` to leave it out. */
  runAction(actionId: string, label: string): ReactNode;
}) {
  const badge = firstBadge(status.primitives);
  const actions = (status.actions ?? []).slice(0, MAX_SLOT_ACTIONS);
  const age = result.cachedAt !== undefined && Number.isFinite(result.cachedAt) ? new Date(result.cachedAt) : null;
  return (
    <div {...stylex.props(rowStyles.row, styles.content)}>
      {badge !== undefined && <Badge primitive={badge} oneLine />}
      {age !== null && (
        <span data-testid="plugin-card-age" title={`Cached at ${age.toLocaleString()}`} {...stylex.props(styles.age)}>
          {`Cached ${formatRelative(age.toISOString(), now)}`}
        </span>
      )}
      {actions.map((action, index) => {
        const { target } = action;
        // Labels may repeat, and the list never reorders while shown.
        if ('run' in target) return <Fragment key={index}>{runAction(target.run, action.label)}</Fragment>;
        return (
          <button
            key={index}
            type="button"
            title={action.label}
            onClick={() => onOpen(target.page)}
            {...stylex.props(controlStyles.quiet, controlStyles.focusRing, actionStyle)}
          >
            {action.label}
          </button>
        );
      })}
    </div>
  );
}

type DeclaredActions = PluginState['actions'];

/**
 * `<job name> waits at <decision title>`. The job name comes from the decision,
 * or from the action's label when the decision's name is missing or blank.
 */
export function waitingText({ job, decision }: WaitingJob, actions: DeclaredActions): string {
  const name = decision.jobName?.trim() ? decision.jobName : actionLabel(actions.get(job.pluginPath), job.actionId);
  return `${name} waits at ${decision.title}`;
}

/**
 * A waiting job as a one-line warning badge and an Open control that opens
 * its thread by plugin path and job id (ADR-0058 clauses 12 and 15). Without
 * `openJob`, the row has no Open control.
 */
function WaitingRow({
  waiting,
  actions,
  openJob,
}: {
  waiting: WaitingJob;
  actions: DeclaredActions;
  openJob: PluginCardContextValue['openJob'];
}) {
  const text = waitingText(waiting, actions);
  const { pluginPath, jobId } = waiting.job;
  return (
    <div data-testid="waiting-job" {...stylex.props(rowStyles.row, styles.content)}>
      <Badge primitive={{ type: 'badge', label: text, tone: 'warning' }} oneLine />
      {openJob !== undefined && (
        <button
          type="button"
          aria-label={`Open ${text}`}
          onClick={() => openJob(pluginPath, jobId)}
          {...stylex.props(controlStyles.quiet, controlStyles.focusRing, actionStyle)}
        >
          Open
        </button>
      )}
    </div>
  );
}

/** The +N button and the dialog that lists the other waiting jobs and applicable plugins. */
function MorePlugins({
  plugins,
  waiting,
  actions,
  openJob,
}: {
  plugins: readonly SlotPlugin[];
  waiting: readonly WaitingJob[];
  actions: DeclaredActions;
  openJob: PluginCardContextValue['openJob'];
}) {
  const count = plugins.length + waiting.length;
  const label =
    waiting.length === 0 ? `${count} more ${count === 1 ? 'plugin' : 'plugins'}` : `${count} more`;
  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>
        <button
          type="button"
          title={label}
          {...stylex.props(controlStyles.quiet, controlStyles.link, controlStyles.focusRing, styles.more)}
        >
          {`+${count}`}
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay {...stylex.props(dialogStyles.overlay)} />
        <Dialog.Content aria-modal="true" aria-describedby={undefined} {...stylex.props(dialogStyles.panel)}>
          <Dialog.Title {...stylex.props(dialogStyles.title)}>
            {waiting.length === 0 ? 'More plugins' : plugins.length === 0 ? 'More waiting jobs' : 'More waiting jobs and plugins'}
          </Dialog.Title>
          {waiting.length > 0 && (
            <ul aria-label="Waiting jobs" {...stylex.props(styles.list)}>
              {waiting.map((job) => (
                <li key={job.key} data-testid="more-waiting-job">
                  <WaitingRow waiting={job} actions={actions} openJob={openJob} />
                </li>
              ))}
            </ul>
          )}
          {plugins.length > 0 && (
            <ul aria-label="More plugins" {...stylex.props(styles.list)}>
              {plugins.map((plugin) => (
                <li key={plugin.pluginPath} data-testid="more-plugin" {...stylex.props(rowStyles.row)}>
                  <PluginSummary plugin={plugin} />
                  <span title={plugin.pluginPath} {...stylex.props(rowStyles.truncate, styles.path)}>
                    {plugin.pluginPath}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div {...stylex.props(dialogStyles.actions)}>
            <Dialog.Close asChild>
              <button type="button" {...stylex.props(controlStyles.button, controlStyles.focusRing, dialogStyles.button)}>
                Close
              </button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** A plugin's badge, or the title of its error, in the +N dialog. */
function PluginSummary({ plugin }: { plugin: SlotPlugin }) {
  const run = plugin.result === null ? NEEDS_REVIEW_RESULT : plugin.result.result;
  if (!run.ok) return <span {...stylex.props(rowStyles.fixed)}>{PLUGIN_ERROR_TITLES[run.kind]}</span>;
  const badge = firstBadge(run.value.primitives);
  if (badge === undefined) return <span {...stylex.props(rowStyles.fixed, styles.muted)}>No badge</span>;
  return <Badge primitive={badge} oneLine />;
}
