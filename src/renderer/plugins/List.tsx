// A plugin's grouped list, under its title drawn by `SectionHeading` (ADR-0071
// clause 4). A group's label is one `div` with `role="heading"` and
// `aria-level="3"`, and no other component draws that element (clause 5).
// Each item shows its title, detail and meta text,
// and a tone, when it has one, colours the item's leading edge. Every string
// is hostile plugin output (ADR-0049 clause 16). The titles, detail and meta
// render only as text children. The tone also goes in `data-tone`, but only
// after `toneColors` has checked it is one of the five tone names.
//
// An item with a `target` renders as one native button that fills the row,
// with the item's text and a chevron inside it and nothing else interactive
// (ADR-0068 clauses 3 to 6). Being a native button with no `tabIndex` and no
// key handler, it takes Tab focus and opens on Enter or Space. A press sends
// the target object the plugin gave, never the row's position (clause 9): a
// page target goes to `onOpenPage`, and a run target goes through
// `useRunTarget`, the same path as an action button (clause 7). A row whose
// kind of target has no handler from the caller renders as a row without one.

import * as stylex from '@stylexjs/stylex';
import { useState, type ReactNode } from 'react';
import type { ListItem, ListPrimitive, PageTarget, RunActionTarget } from '../../shared/pluginViews';
import { controlStyles } from '../components/controlStyles';
import { ChevronRightIcon } from '../components/icons';
import { SectionHeading } from '../components/patterns/SectionHeading';
import { ACTION_NOT_DECLARED, type PluginActionHandlers } from './PluginActionRow';
import { PluginErrorCard, type FailedPluginRunResult } from './PluginErrorCard';
import { useRunTarget, type RunTargetOptions } from './runTarget';
import { toneColors } from './tones';

const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-group)',
    minWidth: 0,
  },
  group: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-2)',
  },
  // The ramp's third level, below the list title's SectionHeading (ADR-0070 clause 2).
  groupLabel: {
    color: 'var(--color-text)',
    fontSize: 'var(--font-size-group-label)',
    fontWeight: 'var(--font-weight-group-label)',
    lineHeight: 'var(--line-height-tight)',
    margin: 0,
    overflowWrap: 'anywhere',
  },
  items: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-2)',
    listStyle: 'none',
    margin: 0,
    padding: 0,
  },
  item: {
    borderInlineStartColor: 'var(--color-transparent)',
    borderInlineStartStyle: 'solid',
    borderInlineStartWidth: 'var(--space-1)',
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-1)',
    minWidth: 0,
    paddingInlineStart: 'var(--space-4)',
  },
  tone: (color: string) => ({ borderInlineStartColor: color }),
  itemTitle: {
    color: 'var(--color-text)',
    fontSize: 'var(--font-size-md)',
    lineHeight: 'var(--line-height-tight)',
    overflowWrap: 'anywhere',
  },
  secondary: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-sm)',
    lineHeight: 'var(--line-height-normal)',
    overflowWrap: 'anywhere',
  },
  // The button carries the row's inline padding, so its hover and focus ring cover the whole row.
  targetItem: {
    paddingInlineStart: 0,
  },
  rowButton: {
    alignItems: 'center',
    backgroundColor: {
      default: 'var(--color-transparent)',
      ':hover': 'var(--color-surface-hover)',
    },
    borderRadius: 'var(--radius-sm)',
    borderStyle: 'none',
    borderWidth: 0,
    color: 'inherit',
    cursor: {
      default: 'pointer',
      ':disabled': 'default',
    },
    display: 'flex',
    fontFamily: 'inherit',
    fontSize: 'inherit',
    gap: 'var(--space-4)',
    margin: 0,
    minWidth: 0,
    paddingBlock: 'var(--space-1)',
    paddingInline: 'var(--space-4)',
    textAlign: 'start',
    transitionDuration: 'var(--motion-duration-fast)',
    transitionProperty: 'background-color',
    transitionTimingFunction: 'var(--motion-easing-standard)',
    // Capped, so on a wide page the end-aligned chevron stays near the row text.
    maxWidth: 'var(--size-target-row-max-width)',
    width: '100%',
  },
  rowText: {
    display: 'flex',
    flexDirection: 'column',
    flexGrow: 1,
    gap: 'var(--space-1)',
    minWidth: 0,
  },
});

/** What a list needs to run a row's `{ run }` or `{ run, input }` target. */
export interface ListRunTargets {
  pluginPath: string;
  /** The repo's realpath for a repo page or repo job, `null` for a nav page or no-repo job. */
  repo: string | null;
  handlers: Pick<PluginActionHandlers, 'declared' | 'runAction' | 'onOpenJob'>;
}

/** What the caller gives a list for rows with a target. */
export interface ListTargetHandlers {
  /** Called with a row's page target, as the plugin gave it. */
  onOpenPage?: ((target: PageTarget) => void) | undefined;
  runTargets?: ListRunTargets | undefined;
}

function ItemText({ item }: { item: ListItem }) {
  return (
    <>
      <span {...stylex.props(styles.itemTitle)}>{item.title}</span>
      {item.detail !== undefined && <span {...stylex.props(styles.secondary)}>{item.detail}</span>}
      {item.meta !== undefined && <span {...stylex.props(styles.secondary)}>{item.meta}</span>}
    </>
  );
}

interface RowButtonProps {
  item: ListItem;
  disabled?: boolean;
  onClick(): void;
}

function RowButton({ item, disabled = false, onClick }: RowButtonProps) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      {...stylex.props(styles.rowButton, controlStyles.focusRing)}
    >
      <span {...stylex.props(styles.rowText)}>
        <ItemText item={item} />
      </span>
      <ChevronRightIcon />
    </button>
  );
}

function RunRowButton({ item, target, runTargets }: { item: ListItem; target: RunActionTarget; runTargets: ListRunTargets }) {
  const { pluginPath, repo, handlers } = runTargets;
  const declared = handlers.declared?.find((action) => action.id === target.run);
  // Main checked the target, but the plugin may have been described again since.
  if (declared === undefined) return <PluginErrorCard result={ACTION_NOT_DECLARED} />;
  return (
    <DeclaredRunRowButton
      item={item}
      run={{ pluginPath, repo, action: declared, runAction: handlers.runAction, onOpenJob: handlers.onOpenJob, presetInput: target.input }}
    />
  );
}

function DeclaredRunRowButton({ item, run }: { item: ListItem; run: RunTargetOptions }) {
  const [stale, setStale] = useState<FailedPluginRunResult | null>(null);
  const { press, submitting, openJobId, dialog } = useRunTarget({ ...run, onStale: setStale });
  // The hook closed the dialog. The card takes the button's place, so the row
  // offers nothing more to press (ADR-0058 clause 15, ADR-0068 clause 9).
  if (stale !== null) return <PluginErrorCard result={stale} />;
  return (
    <>
      <RowButton
        item={item}
        disabled={submitting}
        onClick={openJobId === null ? press : () => run.onOpenJob(openJobId)}
      />
      {dialog}
    </>
  );
}

/** The row's button when the caller handles its kind of target, or `null`. */
function targetButton(item: ListItem, { onOpenPage, runTargets }: ListTargetHandlers): ReactNode {
  const { target } = item;
  if (target === undefined) return null;
  if ('page' in target) return onOpenPage === undefined ? null : <RowButton item={item} onClick={() => onOpenPage(target)} />;
  return runTargets === undefined ? null : <RunRowButton item={item} target={target} runTargets={runTargets} />;
}

function Item({ item, handlers }: { item: ListItem; handlers: ListTargetHandlers }) {
  const toneStyle = item.tone === undefined ? null : styles.tone(toneColors(item.tone).fg);
  const button = targetButton(item, handlers);
  if (button === null) {
    return (
      <li data-tone={item.tone} {...stylex.props(styles.item, toneStyle)}>
        <ItemText item={item} />
      </li>
    );
  }
  return (
    <li data-tone={item.tone} {...stylex.props(styles.item, styles.targetItem, toneStyle)}>
      {button}
    </li>
  );
}

/**
 * A target row's key holds its target, so a row's run state, such as an open
 * dialog or a `STALE` card, never passes to a row with another target at the
 * same position. The position keeps duplicate rows apart.
 */
function itemKey(item: ListItem, index: number): string {
  return item.target === undefined ? String(index) : `${index}:${JSON.stringify(item.target)}`;
}

export interface ListProps extends ListTargetHandlers {
  primitive: ListPrimitive;
}

export function List({ primitive, onOpenPage, runTargets }: ListProps) {
  const handlers: ListTargetHandlers = { onOpenPage, runTargets };
  return (
    <div {...stylex.props(styles.root)}>
      {primitive.title !== undefined && <SectionHeading>{primitive.title}</SectionHeading>}
      {primitive.groups.map((group, groupIndex) => (
        <div key={groupIndex} {...stylex.props(styles.group)}>
          {group.title !== undefined && (
            <div role="heading" aria-level={3} {...stylex.props(styles.groupLabel)}>
              {group.title}
            </div>
          )}
          <ul {...stylex.props(styles.items)}>
            {group.items.map((item, index) => (
              <Item key={itemKey(item, index)} item={item} handlers={handlers} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
