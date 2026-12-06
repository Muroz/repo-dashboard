// A card's `repo.card` slot (ADR-0049 clauses 9 and 10). It shows the first
// plugin that applies to the repo, in settings order: its badge, at most two
// actions that open that plugin's pages, and a +N button that lists the other
// plugins in a dialog. The slot's height comes from `--plugin-card-slot-height`
// in every state, and the dialog is an overlay, so nothing in the slot changes
// the card's height. Every plugin string renders as a React text child or a
// `title` attribute, never as markup (ADR-0049 clauses 2, 3 and 16).

import * as Dialog from '@radix-ui/react-dialog';
import * as stylex from '@stylexjs/stylex';
import { createContext, useContext, useRef, useState } from 'react';
import type { BadgePrimitive } from '../../shared/pluginViews';
import type { PluginRunResult, PluginStatus } from '../../shared/types';
import { controlStyles } from '../components/controlStyles';
import { dialogStyles } from '../components/dialogStyles';
import { formatRelative } from '../components/repoCard/format';
import { rowStyles } from '../components/rowLayout';
import { PluginCardSlotSkeleton } from '../components/skeletons/PluginCardSlotSkeleton';
import { hasCardSlot, resultKey, type IncomingCardResult, type PluginState } from '../store/pluginStore';
import { Badge } from './Badge';
import { PLUGIN_ERROR_TITLES, PluginErrorCard, type FailedPluginRunResult } from './PluginErrorCard';
import { PAGE_UNREACHABLE_MESSAGE } from './PluginNavPage';
import { PLUGIN_TONE_COLORS } from './tones';

type PageResult = PluginRunResult<PluginStatus>;

/** What every card's slot reads: the plugin store's state and the bridge call that opens a plugin page. */
export interface PluginCardContextValue {
  state: PluginState;
  /** `PluginsApi.openPage`. A card action always passes the card's repo realpath (ADR-0049 clause 14). */
  openPage(pluginPath: string, pageId: string, repoRealpath: string): Promise<PageResult>;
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

const unreachable: FailedPluginRunResult = { ok: false, kind: 'SPAWN', message: PAGE_UNREACHABLE_MESSAGE, stderr: '' };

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

export interface PluginCardSlotProps {
  repoRealpath: string;
  /** True while the repo has no details yet. With no plugin result either, the slot shows a skeleton. */
  loading: boolean;
  /** The clock for a cached result's age. */
  now: Date;
}

/**
 * Renders nothing unless an enabled plugin declares `repo.card` or a plugin
 * with one awaits review after a hash change (ADR-0049 clauses 9 and 10).
 */
export function PluginCardSlot(props: PluginCardSlotProps) {
  const context = useContext(PluginCardContext);
  if (context === null || !hasCardSlot(context.state)) return null;
  return <SlotContent {...props} context={context} />;
}

function SlotContent({ repoRealpath, loading, now, context }: PluginCardSlotProps & { context: PluginCardContextValue }) {
  const plugins = applicablePlugins(context.state, repoRealpath);
  const [first, ...others] = plugins;
  const { error: openError, open } = useOpenError(context, repoRealpath, first);

  let content;
  if (first === undefined) {
    content = loading ? <PluginCardSlotSkeleton /> : null;
  } else if (openError !== null) {
    content = <PluginErrorCard oneLine result={openError} />;
  } else if (first.result === null) {
    content = <PluginErrorCard oneLine result={NEEDS_REVIEW_RESULT} />;
  } else if (!first.result.result.ok) {
    content = <PluginErrorCard oneLine result={first.result.result} />;
  } else {
    content = <SlotRow result={first.result} status={first.result.result.value} now={now} onOpen={open} />;
  }

  return (
    <div data-testid="plugin-card-slot" {...stylex.props(styles.slot)}>
      <div {...stylex.props(styles.main)}>{content}</div>
      {others.length > 0 && <MorePlugins plugins={others} />}
    </div>
  );
}

/**
 * The failed result of the last action click, or `null`. A click's error shows
 * only while the slot still shows the result it was made from, and only for
 * the newest click.
 */
function useOpenError(context: PluginCardContextValue, repoRealpath: string, first: SlotPlugin | undefined) {
  const [error, setError] = useState<{ from: IncomingCardResult; result: FailedPluginRunResult } | null>(null);
  const latest = useRef(0);
  const shown = first?.result ?? null;
  const open = (pageId: string) => {
    if (first === undefined || shown === null) return;
    const request = ++latest.current;
    const settle = (result: PageResult) => {
      if (request !== latest.current) return;
      setError(result.ok ? null : { from: shown, result });
    };
    setError(null);
    context.openPage(first.pluginPath, pageId, repoRealpath).then(settle, () => settle(unreachable));
  };
  return { error: error !== null && error.from === shown ? error.result : null, open };
}

function SlotRow({
  result,
  status,
  now,
  onOpen,
}: {
  result: IncomingCardResult;
  status: PluginStatus;
  now: Date;
  onOpen(pageId: string): void;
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
      {actions.map((action, index) => (
        <button
          // Labels may repeat, and the list never reorders while shown.
          key={index}
          type="button"
          title={action.label}
          onClick={() => onOpen(action.target.page)}
          {...stylex.props(controlStyles.quiet, controlStyles.link, controlStyles.focusRing, rowStyles.truncate, styles.action)}
        >
          {action.label}
        </button>
      ))}
    </div>
  );
}

/** The +N button and the dialog that lists the other applicable plugins. */
function MorePlugins({ plugins }: { plugins: readonly SlotPlugin[] }) {
  const label = `${plugins.length} more ${plugins.length === 1 ? 'plugin' : 'plugins'}`;
  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>
        <button
          type="button"
          title={label}
          {...stylex.props(controlStyles.quiet, controlStyles.link, controlStyles.focusRing, styles.more)}
        >
          {`+${plugins.length}`}
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay {...stylex.props(dialogStyles.overlay)} />
        <Dialog.Content aria-modal="true" aria-describedby={undefined} {...stylex.props(dialogStyles.panel)}>
          <Dialog.Title {...stylex.props(dialogStyles.title)}>More plugins</Dialog.Title>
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
