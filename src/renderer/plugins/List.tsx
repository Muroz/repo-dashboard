// A plugin's grouped list, under its title drawn by `SectionHeading` (ADR-0071
// clause 4). A group's label is one `div` with `role="heading"` and
// `aria-level="3"`, and no other component draws that element (clause 5).
// Inside it, one native button folds the group (ADR-0072 clause 3). It holds
// the fold arrow, the label and the number of items received, and takes Tab
// focus and Enter or Space with no `tabIndex` or key handler of its own. The
// fold lives in `store/pluginListFoldStore.ts`, keyed by the caller's
// `foldScope` and the label. A group with no label has no button and always
// shows open.
//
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
import { useState, useSyncExternalStore, type ReactNode } from 'react';
import type { ListItem, ListPrimitive, PageTarget, RunActionTarget } from '../../shared/pluginViews';
import { controlStyles } from '../components/controlStyles';
import { ChevronDownIcon, ChevronRightIcon } from '../components/icons';
import { SectionHeading } from '../components/patterns/SectionHeading';
import {
  getListGroupFold,
  listFoldsVersion,
  setListGroupFold,
  subscribeListFolds,
} from '../store/pluginListFoldStore';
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
  // A native button with its own look reset, so it reads as the label it holds.
  foldButton: {
    alignItems: 'center',
    backgroundColor: {
      default: 'var(--color-transparent)',
      ':hover': 'var(--color-surface-hover)',
    },
    borderRadius: 'var(--radius-sm)',
    borderStyle: 'none',
    borderWidth: 0,
    color: 'inherit',
    cursor: 'pointer',
    display: 'inline-flex',
    fontFamily: 'inherit',
    fontSize: 'inherit',
    fontWeight: 'inherit',
    gap: 'var(--space-item)',
    lineHeight: 'inherit',
    margin: 0,
    maxWidth: '100%',
    minWidth: 0,
    paddingBlock: 0,
    paddingInline: 'var(--space-item)',
    textAlign: 'start',
    transitionDuration: 'var(--motion-duration-fast)',
    transitionProperty: 'background-color',
    transitionTimingFunction: 'var(--motion-easing-standard)',
  },
  groupTitle: {
    minWidth: 0,
    overflowWrap: 'anywhere',
  },
  groupCount: {
    color: 'var(--color-text-muted)',
    flexShrink: 0,
    fontVariantNumeric: 'tabular-nums',
  },
  // The same arrow as a Repos list section header: down while open, turned
  // to point right while folded.
  foldArrow: {
    color: 'var(--color-text-muted)',
    display: 'flex',
    flexShrink: 0,
    transitionDuration: 'var(--motion-duration-fast)',
    transitionProperty: 'transform',
    transitionTimingFunction: 'var(--motion-easing-standard)',
  },
  folded: {
    transform: 'rotate(-90deg)',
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

/**
 * Where a list's folds belong: the plugin, the view that drew the list and its
 * repo. A page passes its page id as `viewId`, and a job passes `job:<jobId>`.
 */
export interface ListFoldScope {
  pluginPath: string;
  viewId: string;
  /** The repo's realpath, or `null` for a view with no repo. */
  repoRealpath: string | null;
}

function Items({ items, handlers }: { items: readonly ListItem[]; handlers: ListTargetHandlers }) {
  return (
    <ul {...stylex.props(styles.items)}>
      {items.map((item, index) => (
        <Item key={itemKey(item, index)} item={item} handlers={handlers} />
      ))}
    </ul>
  );
}

interface LabelledGroupProps {
  title: string;
  collapsed: boolean | undefined;
  items: readonly ListItem[];
  foldScope: ListFoldScope;
  handlers: ListTargetHandlers;
}

/**
 * A labelled group (ADR-0072 clauses 3 and 6). The user's last fold in the
 * store wins; with none, the plugin's `collapsed` picks the start. The store
 * is read only under a label in the current result, so an entry for a label
 * the plugin no longer returns is ignored, and counts again if it comes back
 * (clause 7). The count is the number of items received, never a plugin field
 * (clause 10). Folding calls nothing but the store (clause 8).
 */
function LabelledGroup({ title, collapsed, items, foldScope, handlers }: LabelledGroupProps) {
  useSyncExternalStore(subscribeListFolds, listFoldsVersion);
  const key = { ...foldScope, groupLabel: title };
  const folded = getListGroupFold(key) ?? collapsed === true;
  return (
    <div {...stylex.props(styles.group)}>
      <div role="heading" aria-level={3} {...stylex.props(styles.groupLabel)}>
        <button
          type="button"
          aria-expanded={!folded}
          onClick={() => setListGroupFold(key, !folded)}
          {...stylex.props(styles.foldButton, controlStyles.focusRing)}
        >
          <span data-testid="fold-arrow" {...stylex.props(styles.foldArrow, folded && styles.folded)}>
            <ChevronDownIcon />
          </span>
          <span {...stylex.props(styles.groupTitle)}>{title}</span>
          {/* Flex layout drops this space, but it keeps the title and count
              apart in the button's accessible name. */}
          {' '}
          <span data-testid="group-count" {...stylex.props(styles.groupCount)}>
            {items.length}
          </span>
        </button>
      </div>
      {!folded && <Items items={items} handlers={handlers} />}
    </div>
  );
}

export interface ListProps extends ListTargetHandlers {
  primitive: ListPrimitive;
  /** Required, so every view that draws a list names where its folds belong. */
  foldScope: ListFoldScope;
}

export function List({ primitive, onOpenPage, runTargets, foldScope }: ListProps) {
  const handlers: ListTargetHandlers = { onOpenPage, runTargets };
  return (
    <div {...stylex.props(styles.root)}>
      {primitive.title !== undefined && <SectionHeading>{primitive.title}</SectionHeading>}
      {primitive.groups.map((group, groupIndex) =>
        group.title === undefined ? (
          // An unlabelled group always shows open, whatever its `collapsed` (ADR-0072 clause 6).
          <div key={groupIndex} {...stylex.props(styles.group)}>
            <Items items={group.items} handlers={handlers} />
          </div>
        ) : (
          <LabelledGroup
            key={groupIndex}
            title={group.title}
            collapsed={group.collapsed}
            items={group.items}
            foldScope={foldScope}
            handlers={handlers}
          />
        ),
      )}
    </div>
  );
}
