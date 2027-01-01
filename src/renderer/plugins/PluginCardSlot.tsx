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
// The rows and buttons live in `components/repoCard/CardSlotButtons.tsx`.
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

import * as stylex from '@stylexjs/stylex';
import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { PluginJobsApi } from '../../shared/types';
import { JobRow, MoreItems, NEEDS_REVIEW_RESULT, SlotRow } from '../components/repoCard/CardSlotButtons';
import { PluginCardSlotSkeleton } from '../components/skeletons/PluginCardSlotSkeleton';
import { selectCardSlot, selectRunningJobKeys, type CardSlot } from '../selectors/jobList';
import { initialJobsState, jobKey, useJobsStore, type JobsState } from '../store/jobsStore';
import { hasCardSlot, resultKey, type IncomingCardResult, type PluginState } from '../store/pluginStore';
import { ReportVisibleJob } from './JobThreadPage';
import { PluginActionButton } from './PluginActionButton';
import { PluginErrorCard, type FailedPluginRunResult } from './PluginErrorCard';

export {
  firstBadge,
  MAX_SLOT_ACTIONS,
  NEEDS_REVIEW_RESULT,
  slotLinkClassName,
} from '../components/repoCard/CardSlotButtons';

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
});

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
            runAction={(action) => {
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
                  inCardSlot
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
