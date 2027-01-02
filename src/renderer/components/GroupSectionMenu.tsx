// The action list on a stored group's section header. Ungrouped is not a
// stored group, so its header never renders this (ADR-0065 clause 2). Radix
// does the opening, closing, keyboard movement and focus return. This overlay
// holds only the action list; the section's cards still open inline
// (ADR-0019 clause 6).

import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import * as stylex from '@stylexjs/stylex';
import { useRef } from 'react';
import type { GroupDirection } from '../../shared/types';
import { controlStyles } from './controlStyles';
import { IconButton } from './IconButton';
import { MoreHorizontalIcon } from './icons';

const styles = stylex.create({
  list: {
    backgroundColor: 'var(--color-surface-raised)',
    borderColor: 'var(--color-border)',
    borderRadius: 'var(--radius-md)',
    borderStyle: 'solid',
    borderWidth: 1,
    boxShadow: 'var(--shadow-lg)',
    color: 'var(--color-text)',
    fontFamily: 'var(--font-family-sans)',
    fontSize: 'var(--font-size-sm)',
    lineHeight: 'var(--line-height-normal)',
    padding: 'var(--space-item)',
    // Level with the tooltips, which come earlier in the page, so the list covers them.
    zIndex: 10,
  },
  item: {
    backgroundColor: {
      default: 'var(--color-transparent)',
      ':hover': 'var(--color-control-bg-hover)',
      ':focus': 'var(--color-control-bg-hover)',
    },
    borderRadius: 'var(--radius-sm)',
    cursor: 'pointer',
    paddingBlock: 'var(--space-item)',
    paddingInline: 'var(--space-item)',
    userSelect: 'none',
  },
  disabled: {
    backgroundColor: 'var(--color-transparent)',
    color: 'var(--color-text-muted)',
    cursor: 'default',
  },
});

export interface GroupSectionMenuProps {
  /** The user's group name. It goes only in the trigger's label, as text. */
  groupName: string;
  /** Disables Move up. */
  isFirst: boolean;
  /** Disables Move down. */
  isLast: boolean;
  onRename(): void;
  onMove(direction: GroupDirection): void;
  /** Runs at once, with no confirmation: the Undo message is the way back. */
  onDelete(): void;
}

export function GroupSectionMenu({ groupName, isFirst, isLast, onRename, onMove, onDelete }: GroupSectionMenuProps) {
  // Rename puts a text field in the header and focuses it. Radix would move
  // focus back to the trigger as the menu closes, so skip that once.
  const keepFocus = useRef(false);
  const item = (disabled: boolean) => stylex.props(styles.item, controlStyles.focusRing, disabled && styles.disabled);
  return (
    // A modal menu traps focus until it unmounts, so it would pull focus back
    // from the rename field and then drop it on the page.
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <IconButton label={`Group actions for ${groupName}`} icon={MoreHorizontalIcon} size="md" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          onCloseAutoFocus={(event) => {
            if (!keepFocus.current) return;
            keepFocus.current = false;
            event.preventDefault();
          }}
          {...stylex.props(styles.list)}
        >
          <DropdownMenu.Item
            onSelect={() => {
              keepFocus.current = true;
              onRename();
            }}
            {...item(false)}
          >
            Rename
          </DropdownMenu.Item>
          <DropdownMenu.Item disabled={isFirst} onSelect={() => onMove('up')} {...item(isFirst)}>
            Move up
          </DropdownMenu.Item>
          <DropdownMenu.Item disabled={isLast} onSelect={() => onMove('down')} {...item(isLast)}>
            Move down
          </DropdownMenu.Item>
          <DropdownMenu.Item onSelect={onDelete} {...item(false)}>
            Delete
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
