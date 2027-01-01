// A card's `repo.card` slot (ADR-0049 clauses 9 and 10, ADR-0062). It draws
// what `selectCardSlot` in `selectors/jobList.ts` picks and ranks nothing
// itself (ADR-0062 clause 1):
//
// - a job waiting at a decision, as a warning badge with an Answer button;
// - a job that failed since the user last opened it, as an error badge with an
//   Open button;
// - a running job, as its action label with a Watch button;
// - the first applicable plugin's badge. In a version 1 status, its first card
//   action is the main button and its second, if any, a secondary one beside
//   it. A version 0 status shows every action in the link look.
//
// Every job button opens the job page through the provider's `openJob`. Run
// actions go through `PluginActionButton`. The other jobs and plugins sit
// behind one "N more" control whose list opens in a dialog, outside the card.
// The slot's height comes from `--plugin-card-slot-height`, one row, in every
// state, so switching states never changes the card's height (ADR-0062 clause
// 6). Each state draws on that one row: long text is cut with an ellipsis
// before any button gives way.
//
// Every plugin string renders as a React text child or a `title` or
// `aria-label` attribute, never as markup (ADR-0049 clauses 2, 3 and 16).

import * as Dialog from '@radix-ui/react-dialog';
import * as stylex from '@stylexjs/stylex';
import { createContext, Fragment, useContext, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { BadgePrimitive } from '../../shared/pluginViews';
import type { PluginJobsApi, PluginStatus, PluginStatusAction } from '../../shared/types';
import { controlStyles } from '../components/controlStyles';
import { dialogStyles } from '../components/dialogStyles';
import { formatRelative } from '../components/repoCard/format';
import { rowStyles } from '../components/rowLayout';
import { PluginCardSlotSkeleton } from '../components/skeletons/PluginCardSlotSkeleton';
import {
  selectCardSlot,
  selectRunningJobKeys,
  type CardSlot,
  type CardSlotJob,
  type CardSlotMoreItem,
} from '../selectors/jobList';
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
  /**
   * Opens the job page of job `jobId` of the plugin at `pluginPath`. Without
   * it, job rows show no Answer, Open or Watch button.
   */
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

const noSubscribe = (): (() => void) => () => {};
const noJobs = (): JobsState => initialJobsState;

/** The jobs store's live state, or the empty state when no `JobsStoreProvider` is above. */
export function useJobsState(): JobsState {
  const store = useJobsStore();
  return useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.getState ?? noJobs);
}

/**
 * What the slot of `repoRealpath` shows, from `selectCardSlot`, or `null` when
 * no `PluginCardProvider` is above. `RepoCard` reads it for its edge colour.
 */
export function useCardSlot(repoRealpath: string): CardSlot<SlotPlugin> | null {
  const context = useContext(PluginCardContext);
  const jobs = useJobsState();
  if (context === null) return null;
  return selectCardSlot(jobs, context.state, repoRealpath, applicablePlugins(context.state, repoRealpath));
}

const styles = stylex.create({
  // One row in every state (ADR-0019 clause 1). Its children centre on that
  // row, so a one-line badge has as much space below it as above.
  slot: {
    alignItems: 'center',
    display: 'flex',
    flexShrink: 0,
    flexWrap: 'nowrap',
    gap: 'var(--space-item)',
    height: 'var(--plugin-card-slot-height)',
    maxHeight: 'var(--plugin-card-slot-height)',
    minWidth: 0,
    overflow: 'hidden',
  },
  main: {
    flexBasis: 0,
    flexGrow: 1,
    height: '100%',
    minWidth: 0,
    overflow: 'hidden',
  },
  content: {
    height: '100%',
    overflow: 'hidden',
  },
  // The badge, job label or job badge. A basis of 0 means it takes only the
  // room the buttons leave, growing up to its text, so long text is cut with
  // an ellipsis before any button gives way.
  text: {
    alignItems: 'center',
    display: 'flex',
    flexBasis: 0,
    flexGrow: 1,
    flexShrink: 1,
    maxWidth: 'max-content',
    minWidth: 0,
    overflow: 'hidden',
    whiteSpace: 'nowrap',
  },
  // The buttons keep their full width, since the text's basis is 0. They
  // shrink only when they alone are wider than the room the row has, and each
  // button's own style then cuts its label.
  buttons: {
    alignItems: 'center',
    display: 'flex',
    flexShrink: 1,
    gap: 'var(--space-item)',
    minWidth: 0,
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
  jobLabel: {
    fontSize: 'var(--font-size-sm)',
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

/** The link look of a secondary slot action, of every version 0 slot action and of every job button. */
const linkStyle = [controlStyles.link, rowStyles.truncate, styles.action];

/** The class names of a slot button in the link look, for tests that check a button keeps it. */
export const slotLinkClassName = (): string | undefined =>
  stylex.props(controlStyles.quiet, controlStyles.focusRing, linkStyle).className;

/** The bordered look of the badge's main action. */
const mainStyle = [controlStyles.button, rowStyles.truncate, styles.action];

export interface PluginCardSlotProps {
  repoRealpath: string;
  /** True while the repo has no details yet. With no plugin result either, the slot shows a skeleton. */
  loading: boolean;
  /** The clock for a cached result's age. */
  now: Date;
}

/**
 * Renders no slot unless an enabled plugin declares `repo.card`, a plugin
 * with one awaits review after a hash change (ADR-0049 clauses 9 and 10), or
 * an enabled plugin's job on the repo takes the slot. With or without a slot,
 * it reports the repo's running jobs of enabled plugins as visible while
 * mounted.
 */
export function PluginCardSlot(props: PluginCardSlotProps) {
  const context = useContext(PluginCardContext);
  const jobs = useJobsState();
  const slot = useCardSlot(props.repoRealpath);
  if (context === null || slot === null) return null;
  // While the card is mounted, main polls the repo's running jobs every second (ADR-0057 clause 9).
  const reports = selectRunningJobKeys(jobs, context.state, props.repoRealpath).map((key) => (
    <ReportVisibleJob key={jobKey(key)} pluginPath={key.pluginPath} jobId={key.jobId} />
  ));
  const showSlot = slot.kind !== 'empty' || hasCardSlot(context.state);
  return (
    <>
      {reports}
      {showSlot && <SlotContent {...props} context={context} slot={slot} />}
    </>
  );
}

/** A run action's `STALE` reply, held with the card result whose action sent it. */
interface StaleRun {
  source: IncomingCardResult;
  failure: FailedPluginRunResult;
}

function SlotContent({
  repoRealpath,
  loading,
  now,
  context,
  slot,
}: PluginCardSlotProps & { context: PluginCardContextValue; slot: CardSlot<SlotPlugin> }) {
  // A new card result for the plugin drops the error, since its actions were checked again.
  const [stale, setStale] = useState<StaleRun | null>(null);
  const { actions } = context.state;

  let content: ReactNode;
  switch (slot.kind) {
    case 'waiting':
    case 'failed':
    case 'running':
      content = <JobRow job={slot} actions={actions} openJob={context.openJob} />;
      break;
    case 'empty':
      content = loading ? <PluginCardSlotSkeleton /> : null;
      break;
    case 'badge': {
      const { pluginPath, result } = slot.plugin;
      if (result === null) content = <PluginErrorCard oneLine row result={NEEDS_REVIEW_RESULT} />;
      else if (!result.result.ok) content = <PluginErrorCard oneLine row result={result.result} />;
      else if (stale !== null && stale.source === result) content = <PluginErrorCard oneLine row result={stale.failure} />;
      else {
        content = (
          <SlotRow
            result={result}
            status={result.result.value}
            now={now}
            onOpen={(pageId) => context.openPage(pluginPath, pageId, repoRealpath)}
            runAction={(action, style) => {
              const { runAction, openJob } = context;
              const { target } = action;
              if (!('run' in target)) return null;
              const declared = actions.get(pluginPath)?.find((declaredAction) => declaredAction.id === target.run);
              // Main checked the target against the latest `describe`; a plugin
              // re-described since then may no longer declare it.
              if (runAction === undefined || declared === undefined) return null;
              return (
                <PluginActionButton
                  pluginPath={pluginPath}
                  action={declared}
                  buttonLabel={action.label}
                  repo={repoRealpath}
                  runAction={runAction}
                  onOpenJob={(jobId) => openJob?.(pluginPath, jobId)}
                  onStale={(failure) => setStale({ source: result, failure })}
                  buttonStyle={style}
                />
              );
            }}
          />
        );
      }
      break;
    }
  }

  return (
    <div data-testid="plugin-card-slot" data-slot-kind={slot.kind} {...stylex.props(styles.slot)}>
      <div {...stylex.props(styles.main)}>{content}</div>
      {slot.more.length > 0 && <MoreItems items={slot.more} actions={actions} openJob={context.openJob} />}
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
  runAction(action: PluginStatusAction, style: stylex.StyleXStyles): ReactNode;
}) {
  const badge = firstBadge(status.primitives);
  const actions = (status.actions ?? []).slice(0, MAX_SLOT_ACTIONS);
  const age = result.cachedAt !== undefined && Number.isFinite(result.cachedAt) ? new Date(result.cachedAt) : null;
  return (
    <div {...stylex.props(rowStyles.row, styles.content)}>
      {badge !== undefined && (
        <span data-testid="plugin-card-text" {...stylex.props(styles.text)}>
          <Badge primitive={badge} oneLine />
        </span>
      )}
      {age !== null && (
        <span data-testid="plugin-card-age" title={`Cached at ${age.toLocaleString()}`} {...stylex.props(styles.age)}>
          {`Cached ${formatRelative(age.toISOString(), now)}`}
        </span>
      )}
      {actions.length > 0 && (
        <span data-testid="plugin-card-buttons" {...stylex.props(styles.buttons)}>
          {actions.map((action, index) => {
            // In a version 1 status the first action is the main button and the
            // second a secondary one (ADR-0062 clause 4). Every action of a
            // version 0 status keeps the link look, so a version 0 slot looks as
            // it did before version 1.
            const style = status.protocolVersion !== 0 && index === 0 ? mainStyle : linkStyle;
            const { target } = action;
            // Labels may repeat, and the list never reorders while shown, so the index is the key.
            if ('run' in target) return <Fragment key={index}>{runAction(action, style)}</Fragment>;
            return (
              <button
                key={index}
                type="button"
                title={action.label}
                onClick={() => onOpen(target.page)}
                {...stylex.props(controlStyles.quiet, controlStyles.focusRing, style)}
              >
                {action.label}
              </button>
            );
          })}
        </span>
      )}
    </div>
  );
}

type DeclaredActions = PluginState['actions'];

const JOB_BUTTON: Record<CardSlotJob['kind'], string> = { waiting: 'Answer', failed: 'Open', running: 'Watch' };

/** `<action label> waits at <decision title>`. */
function waitingText(job: Extract<CardSlotJob, { kind: 'waiting' }>, actions: DeclaredActions): string {
  return `${actionLabel(actions.get(job.job.pluginPath), job.job.actionId)} waits at ${job.decision.title}`;
}

/**
 * One job as the slot shows it (ADR-0062 clauses 2 and 3): a warning badge
 * with Answer for a waiting job, an error badge with Open for a failed one,
 * and the action label with Watch for a running one. The button opens the
 * job page by plugin path and job id. Without `openJob`, the row has no button.
 */
function JobRow({
  job,
  actions,
  openJob,
}: {
  job: CardSlotJob;
  actions: DeclaredActions;
  openJob: PluginCardContextValue['openJob'];
}) {
  const { pluginPath, jobId, actionId } = job.job;
  const text = job.kind === 'waiting' ? waitingText(job, actions) : actionLabel(actions.get(pluginPath), actionId);
  const button = JOB_BUTTON[job.kind];
  return (
    <div data-testid={`${job.kind}-job`} {...stylex.props(rowStyles.row, styles.content)}>
      <span data-testid="plugin-card-text" {...stylex.props(styles.text)}>
        {job.kind === 'running' ? (
          <span title={text} {...stylex.props(rowStyles.truncate, styles.jobLabel)}>
            {text}
          </span>
        ) : (
          <Badge primitive={{ type: 'badge', label: text, tone: job.kind === 'waiting' ? 'warning' : 'error' }} oneLine />
        )}
      </span>
      {openJob !== undefined && (
        <span data-testid="plugin-card-buttons" {...stylex.props(styles.buttons)}>
          <button
            type="button"
            aria-label={`${button} ${text}`}
            onClick={() => openJob(pluginPath, jobId)}
            {...stylex.props(controlStyles.quiet, controlStyles.focusRing, linkStyle)}
          >
            {button}
          </button>
        </span>
      )}
    </div>
  );
}

/** The "N more" button and the dialog that lists the jobs and plugins behind it (ADR-0062 clause 5). */
function MoreItems({
  items,
  actions,
  openJob,
}: {
  items: readonly CardSlotMoreItem<SlotPlugin>[];
  actions: DeclaredActions;
  openJob: PluginCardContextValue['openJob'];
}) {
  const jobs = items.filter((item): item is CardSlotJob => item.kind !== 'plugin');
  const plugins = items.flatMap((item) => (item.kind === 'plugin' ? [item.plugin] : []));
  const title = jobs.length === 0 ? 'More plugins' : plugins.length === 0 ? 'More jobs' : 'More jobs and plugins';
  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>
        <button
          type="button"
          {...stylex.props(controlStyles.quiet, controlStyles.link, controlStyles.focusRing, styles.more)}
        >
          {`${items.length} more`}
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay {...stylex.props(dialogStyles.overlay)} />
        <Dialog.Content aria-modal="true" aria-describedby={undefined} {...stylex.props(dialogStyles.panel)}>
          <Dialog.Title {...stylex.props(dialogStyles.title)}>{title}</Dialog.Title>
          {jobs.length > 0 && (
            <ul aria-label="More jobs" {...stylex.props(styles.list)}>
              {jobs.map((job) => (
                <li key={job.key} data-testid="more-job">
                  <JobRow job={job} actions={actions} openJob={openJob} />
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

/** A plugin's badge, or the title of its error, in the "N more" dialog. */
function PluginSummary({ plugin }: { plugin: SlotPlugin }) {
  const run = plugin.result === null ? NEEDS_REVIEW_RESULT : plugin.result.result;
  if (!run.ok) return <span {...stylex.props(rowStyles.fixed)}>{PLUGIN_ERROR_TITLES[run.kind]}</span>;
  const badge = firstBadge(run.value.primitives);
  if (badge === undefined) return <span {...stylex.props(rowStyles.fixed, styles.muted)}>No badge</span>;
  return <Badge primitive={badge} oneLine />;
}
