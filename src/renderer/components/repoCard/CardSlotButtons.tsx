// The rows and buttons that a card's `repo.card` slot draws (ADR-0062):
// the plugin badge row with its actions, a job row, and the "N more" control
// with its dialog. `PluginCardSlot.tsx` picks which one shows.
//
// Every ADR-0062 clause 4 badge button renders through `SlotActionButton`,
// here and in `PluginActionButton` with `inCardSlot`. It keeps the slot's own
// look rather than the shared `Button` (ADR-0076 clauses 9 and 16), so this
// file keeps its own copy of every control style it applies.
//
// This file loads no runtime code from `PluginCardSlot.tsx` or
// `PluginActionButton.tsx`, because `PluginActionButton.tsx` imports it.
// `cardSlotButtons.test.tsx` checks that.
//
// Every plugin string renders as a React text child or a `title` or
// `aria-label` attribute, never as markup (ADR-0049 clauses 2, 3 and 16).

import * as Dialog from '@radix-ui/react-dialog';
import * as stylex from '@stylexjs/stylex';
import { createContext, forwardRef, Fragment, useContext, type ButtonHTMLAttributes, type ReactNode } from 'react';
import type { BadgePrimitive } from '../../../shared/pluginViews';
import type { PluginStatus, PluginStatusAction } from '../../../shared/types';
import { actionLabel } from '../../plugins/actionLabel';
import { Badge } from '../../plugins/Badge';
import type { PluginCardContextValue, SlotPlugin } from '../../plugins/PluginCardSlot';
import { PLUGIN_ERROR_TITLES, type FailedPluginRunResult } from '../../plugins/PluginErrorCard';
import { PLUGIN_TONE_COLORS } from '../../plugins/tones';
import type { CardSlotJob, CardSlotMoreItem } from '../../selectors/jobList';
import type { IncomingCardResult, PluginState } from '../../store/pluginStore';
import { dialogStyles } from '../dialogStyles';
import { rowStyles } from '../rowLayout';
import { formatRelative } from './format';

/** Most actions the slot shows; the rest stay hidden (ADR-0049 clause 9). */
export const MAX_SLOT_ACTIONS = 2;

export const NEEDS_REVIEW_RESULT: FailedPluginRunResult = {
  ok: false,
  kind: 'NEEDS_REVIEW',
  message: 'A plugin file changed or went missing since you approved it, so the app turned the plugin off.',
  stderr: '',
};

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

// The quiet, focus ring, bordered and link values repeat those of the shared
// control looks in `components/`. They stay copies so a
// change to the shared looks can't change the slot (ADR-0075 clause 13).
// StyleX classes are atomic, so the same values give the same classes. The
// class string lists each property where the last style setting it put it,
// so the properties here keep the order the merged styles gave them.
const slotButtonStyles = stylex.create({
  /** The quiet look and the focus ring under every slot action. */
  quiet: {
    backgroundColor: {
      default: 'var(--color-transparent)',
      ':hover': 'var(--color-surface-hover)',
    },
    borderColor: 'var(--color-transparent)',
    borderRadius: 'var(--radius-sm)',
    borderStyle: 'solid',
    borderWidth: 1,
    color: 'inherit',
    cursor: 'pointer',
    fontFamily: 'inherit',
    fontSize: 'inherit',
    padding: 0,
    outlineColor: {
      default: null,
      ':focus-visible': 'var(--focus-ring-color)',
    },
    outlineOffset: {
      default: null,
      ':focus-visible': 'var(--focus-ring-offset)',
    },
    outlineStyle: {
      default: null,
      ':focus-visible': 'solid',
    },
    outlineWidth: {
      default: null,
      ':focus-visible': 'var(--focus-ring-width)',
    },
  },
  /** The bordered look of a version 1 badge's main action, cut with an ellipsis. */
  main: {
    backgroundColor: {
      default: 'var(--color-control-bg)',
      ':hover': 'var(--color-control-bg-hover)',
    },
    borderColor: {
      default: 'var(--color-control-border)',
      ':hover': 'var(--color-control-border-hover)',
    },
    borderRadius: 'var(--radius-md)',
    borderStyle: 'solid',
    borderWidth: 1,
    color: 'var(--color-control-text)',
    cursor: {
      default: 'pointer',
      ':disabled': 'default',
    },
    fontFamily: 'inherit',
    fontWeight: 'var(--font-weight-medium)',
    lineHeight: 'var(--line-height-tight)',
    opacity: {
      default: null,
      ':disabled': 0.6,
    },
    paddingBlock: 'var(--space-1)',
    paddingInline: 'var(--space-4)',
    transitionDuration: 'var(--motion-duration-fast)',
    transitionProperty: 'background-color, border-color',
    transitionTimingFunction: 'var(--motion-easing-standard)',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    flexShrink: 1,
    fontSize: 'var(--font-size-sm)',
    maxWidth: 'max-content',
  },
  /** The link look of a secondary action and of every version 0 action, cut with an ellipsis. */
  link: {
    borderRadius: 'var(--radius-sm)',
    color: {
      default: 'var(--color-link)',
      ':hover': 'var(--color-link-hover)',
    },
    cursor: 'pointer',
    textDecorationLine: 'underline',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    flexShrink: 1,
    fontSize: 'var(--font-size-sm)',
    maxWidth: 'max-content',
  },
});

/** Which look a `SlotActionButton` takes: the bordered main button or the link. */
export type SlotActionLook = 'main' | 'link';

// `PluginActionButton` takes no styling prop for the slot (ADR-0076 clause
// 17), so `SlotRow` passes each action's look down through this context.
const SlotActionLookContext = createContext<SlotActionLook>('link');

export type SlotActionButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'style' | 'className'>;

/**
 * One `repo.card` badge action (ADR-0062 clause 4). It renders a native
 * button with every prop it gets, in the look the nearest `SlotRow` action
 * gives it, or the link look outside one.
 */
export const SlotActionButton = forwardRef<HTMLButtonElement, SlotActionButtonProps>(function SlotActionButton(props, ref) {
  const look = useContext(SlotActionLookContext);
  return <button ref={ref} {...props} {...stylex.props(slotButtonStyles.quiet, slotButtonStyles[look])} />;
});

/** The class names of a slot action in the link look, for tests that check a button keeps it. */
export const slotLinkClassName = (): string | undefined =>
  stylex.props(slotButtonStyles.quiet, slotButtonStyles.link).className;

const styles = stylex.create({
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
  // The job, "N more" and Close buttons' looks, with the same values as the
  // slot action keys above. They are keys of their own so that only
  // `SlotActionButton` applies `slotButtonStyles`.
  quiet: {
    backgroundColor: {
      default: 'var(--color-transparent)',
      ':hover': 'var(--color-surface-hover)',
    },
    borderColor: 'var(--color-transparent)',
    borderRadius: 'var(--radius-sm)',
    borderStyle: 'solid',
    borderWidth: 1,
    color: 'inherit',
    cursor: 'pointer',
    fontFamily: 'inherit',
    fontSize: 'inherit',
    padding: 0,
  },
  focusRing: {
    outlineColor: {
      default: null,
      ':focus-visible': 'var(--focus-ring-color)',
    },
    outlineOffset: {
      default: null,
      ':focus-visible': 'var(--focus-ring-offset)',
    },
    outlineStyle: {
      default: null,
      ':focus-visible': 'solid',
    },
    outlineWidth: {
      default: null,
      ':focus-visible': 'var(--focus-ring-width)',
    },
  },
  button: {
    backgroundColor: {
      default: 'var(--color-control-bg)',
      ':hover': 'var(--color-control-bg-hover)',
    },
    borderColor: {
      default: 'var(--color-control-border)',
      ':hover': 'var(--color-control-border-hover)',
    },
    borderRadius: 'var(--radius-md)',
    borderStyle: 'solid',
    borderWidth: 1,
    color: 'var(--color-control-text)',
    cursor: {
      default: 'pointer',
      ':disabled': 'default',
    },
    fontFamily: 'inherit',
    fontSize: 'var(--font-size-sm)',
    fontWeight: 'var(--font-weight-medium)',
    lineHeight: 'var(--line-height-tight)',
    opacity: {
      default: null,
      ':disabled': 0.6,
    },
    paddingBlock: 'var(--space-1)',
    paddingInline: 'var(--space-4)',
    transitionDuration: 'var(--motion-duration-fast)',
    transitionProperty: 'background-color, border-color',
    transitionTimingFunction: 'var(--motion-easing-standard)',
  },
  link: {
    borderRadius: 'var(--radius-sm)',
    color: {
      default: 'var(--color-link)',
      ':hover': 'var(--color-link-hover)',
    },
    cursor: 'pointer',
    textDecorationLine: 'underline',
  },
});

/** The link look of every job button. */
const linkStyle = [styles.link, rowStyles.truncate, styles.action];

export function SlotRow({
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
  /**
   * The control for a `{ run }` action, which shows the card action's label,
   * or `null` to leave it out. A `SlotActionButton` inside it takes the
   * action's look.
   */
  runAction(action: PluginStatusAction): ReactNode;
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
            const look: SlotActionLook = status.protocolVersion !== 0 && index === 0 ? 'main' : 'link';
            const { target } = action;
            // Labels may repeat, and the list never reorders while shown, so the index is the key.
            if ('run' in target) {
              return (
                <SlotActionLookContext.Provider key={index} value={look}>
                  {runAction(action)}
                </SlotActionLookContext.Provider>
              );
            }
            return (
              <SlotActionLookContext.Provider key={index} value={look}>
                <SlotActionButton type="button" title={action.label} onClick={() => onOpen(target.page)}>
                  {action.label}
                </SlotActionButton>
              </SlotActionLookContext.Provider>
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
export function JobRow({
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
            {...stylex.props(styles.quiet, styles.focusRing, linkStyle)}
          >
            {button}
          </button>
        </span>
      )}
    </div>
  );
}

/** The "N more" button and the dialog that lists the jobs and plugins behind it (ADR-0062 clause 5). */
export function MoreItems({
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
        <button type="button" {...stylex.props(styles.quiet, styles.link, styles.focusRing, styles.more)}>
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
              <button type="button" {...stylex.props(styles.button, styles.focusRing, dialogStyles.button)}>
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
