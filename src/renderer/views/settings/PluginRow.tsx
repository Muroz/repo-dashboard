// One plugin in the Settings list: a header button and, inline below it, the
// row's body, built on the shared `Disclosure`. The list item is the row's one
// bordered box, so the header and the body draw no border of their own. The
// name, version and status render only as React text children (ADR-0047
// clause 18).

import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';
import type { PluginSummary } from '../../../shared/types';
import { controlStyles } from '../../components/controlStyles';
import { Disclosure } from '../../components/Disclosure';
import { ChevronDownIcon } from '../../components/icons';

const styles = stylex.create({
  row: {
    backgroundColor: 'var(--color-surface-raised)',
    borderColor: 'var(--color-border)',
    borderRadius: 'var(--radius-md)',
    borderStyle: 'solid',
    borderWidth: 1,
  },
  header: {
    borderRadius: 'var(--radius-md)',
    borderWidth: 0,
    alignItems: 'center',
    display: 'flex',
    fontSize: 'var(--font-size-md)',
    gap: 'var(--space-item)',
    minHeight: 'var(--row-height-md)',
    paddingBlock: 'var(--size-plugin-control-padding-block)',
    // The same inset as the body's padding, so the name lines up with the labels below it.
    paddingInline: 'var(--space-panel)',
    textAlign: 'start',
    width: '100%',
  },
  name: {
    flexGrow: 1,
    minWidth: 0,
    overflowWrap: 'anywhere',
  },
  version: {
    color: 'var(--color-text-muted)',
    fontFamily: 'var(--font-family-mono)',
    fontSize: 'var(--font-size-sm)',
    overflowWrap: 'anywhere',
  },
  status: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-sm)',
    whiteSpace: 'nowrap',
  },
  // Points down while open and right while closed, as a Repos section header does.
  arrow: {
    color: 'var(--color-text-muted)',
    display: 'flex',
    flexShrink: 0,
    transitionDuration: 'var(--motion-duration-fast)',
    transitionProperty: 'transform',
    transitionTimingFunction: 'var(--motion-easing-standard)',
  },
  closed: {
    transform: 'rotate(-90deg)',
  },
});

export interface PluginRowProps {
  summary: PluginSummary;
  open: boolean;
  onToggle(open: boolean): void;
  /** The open row's content. The row mounts it only while open. */
  children: ReactNode;
  /** Gets the row's list item, so the section can move focus to its header. */
  itemRef?: (item: HTMLLIElement | null) => void;
}

export function PluginRow({ summary, open, onToggle, children, itemRef }: PluginRowProps) {
  return (
    <li ref={itemRef} data-testid="plugin-row" {...stylex.props(styles.row)}>
      <Disclosure
        // The text children give the header its name: name, version, then status.
        label={
          <>
            <span {...stylex.props(styles.name)}>{summary.name}</span>
            {summary.version !== null && (
              <>
                {' '}
                <span {...stylex.props(styles.version)}>{summary.version}</span>
              </>
            )}{' '}
            <span {...stylex.props(styles.status)}>{summary.status}</span>
            <span data-testid="plugin-row-arrow" {...stylex.props(styles.arrow, !open && styles.closed)}>
              <ChevronDownIcon />
            </span>
          </>
        }
        open={open}
        onToggle={onToggle}
        triggerStyle={[controlStyles.quiet, controlStyles.focusRing, styles.header]}
      >
        {/* A closed row mounts no body, so only the open row's buttons are in the page. */}
        {open && children}
      </Disclosure>
    </li>
  );
}
