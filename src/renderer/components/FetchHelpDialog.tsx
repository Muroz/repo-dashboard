// The one dialog that shows the Fetch on refresh help, and the provider that
// lets every FetchHelpLink open it (ADR-0038 clause 3). The help is the README
// section the build bundles, rendered as plain elements: no image, no link and
// no network request (ADR-0038 clauses 6 and 8). It never shows repo data or
// fetch stderr, so every link opens the same fixed text (ADR-0038 clause 9).

import * as Dialog from '@radix-ui/react-dialog';
import * as stylex from '@stylexjs/stylex';
import { createContext, useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { FETCH_HELP_MARKDOWN, FETCH_HELP_TITLE } from '../fetchHelpSection';
import { controlStyles } from './controlStyles';
import { dialogStyles } from './dialogStyles';
import { toFetchHelpBlocks, type FetchHelpBlock, type FetchHelpInline } from './fetchHelpBlocks';

const styles = stylex.create({
  body: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-5)',
    minHeight: 0,
    overflowY: 'auto',
  },
  item: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-4)',
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-5)',
    margin: 0,
    paddingInlineStart: 'var(--space-7)',
  },
  heading: {
    fontSize: 'var(--font-size-md)',
    fontWeight: 'var(--font-weight-semibold)',
    lineHeight: 'var(--line-height-tight)',
    margin: 0,
  },
  code: {
    fontFamily: 'var(--font-family-mono)',
    fontSize: 'var(--font-size-sm)',
  },
  block: {
    backgroundColor: 'var(--color-surface)',
    borderColor: 'var(--color-border)',
    borderRadius: 'var(--radius-md)',
    borderStyle: 'solid',
    borderWidth: 1,
    margin: 0,
    overflowX: 'auto',
    paddingBlock: 'var(--space-4)',
    paddingInline: 'var(--space-5)',
  },
});

// Parsed once: the Markdown is fixed at build time.
const HELP_BLOCKS = toFetchHelpBlocks(FETCH_HELP_MARKDOWN);

function Inlines({ content }: { content: readonly FetchHelpInline[] }) {
  return content.map((part, index) =>
    part.kind === 'code' ? (
      <code key={index} {...stylex.props(styles.code)}>
        {part.text}
      </code>
    ) : (
      part.text
    ),
  );
}

const HEADING_TAGS = { 3: 'h3', 4: 'h4', 5: 'h5', 6: 'h6' } as const;

function Block({ block }: { block: FetchHelpBlock }) {
  switch (block.kind) {
    case 'heading': {
      const Tag = HEADING_TAGS[block.level];
      return (
        <Tag {...stylex.props(styles.heading)}>
          <Inlines content={block.content} />
        </Tag>
      );
    }
    case 'paragraph':
      return (
        <p {...stylex.props(dialogStyles.text)}>
          <Inlines content={block.content} />
        </p>
      );
    case 'bulletList':
    case 'numberedList': {
      const List = block.kind === 'bulletList' ? 'ul' : 'ol';
      return (
        <List {...stylex.props(styles.list)}>
          {block.items.map((item, index) => (
            <li key={index} {...stylex.props(styles.item)}>
              <Blocks blocks={item} />
            </li>
          ))}
        </List>
      );
    }
    case 'code':
      return (
        <pre {...stylex.props(styles.block)}>
          <code {...stylex.props(styles.code)}>{block.text}</code>
        </pre>
      );
  }
}

function Blocks({ blocks }: { blocks: readonly FetchHelpBlock[] }) {
  return blocks.map((block, index) => <Block key={index} block={block} />);
}

export interface FetchHelpDialogProps {
  open: boolean;
  onClose: () => void;
  /** Called after the dialog closes, in place of Radix's own focus return. */
  restoreFocus?: () => void;
}

export function FetchHelpDialog({ open, onClose, restoreFocus }: FetchHelpDialogProps) {
  return (
    <Dialog.Root open={open} onOpenChange={(next) => next || onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay {...stylex.props(dialogStyles.overlay)} />
        <Dialog.Content
          aria-modal="true"
          aria-describedby={undefined}
          data-testid="fetch-help-dialog"
          onCloseAutoFocus={(event) => {
            if (!restoreFocus) return;
            event.preventDefault();
            restoreFocus();
          }}
          {...stylex.props(dialogStyles.panel, dialogStyles.wide)}
        >
          <Dialog.Title {...stylex.props(dialogStyles.title)}>{FETCH_HELP_TITLE}</Dialog.Title>
          <div data-testid="fetch-help-body" {...stylex.props(styles.body)}>
            <Blocks blocks={HELP_BLOCKS} />
          </div>
          <div {...stylex.props(dialogStyles.actions)}>
            <Dialog.Close asChild>
              <button
                type="button"
                {...stylex.props(controlStyles.button, controlStyles.focusRing, dialogStyles.button)}
              >
                Close
              </button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export interface FetchHelpContextValue {
  /** Opens the help. `opener` gets focus back when the dialog closes. */
  open: (opener: HTMLElement | null) => void;
}

export const FetchHelpContext = createContext<FetchHelpContextValue | null>(null);

/** Renders the app's one FetchHelpDialog and lets any FetchHelpLink below it open it. */
export function FetchHelpProvider({ children }: { children: ReactNode }) {
  const [isOpen, setOpen] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const open = useCallback((element: HTMLElement | null) => {
    opener.current = element;
    setOpen(true);
  }, []);
  const close = useCallback(() => setOpen(false), []);
  const restoreFocus = useCallback(() => opener.current?.focus(), []);
  const value = useMemo(() => ({ open }), [open]);
  return (
    <FetchHelpContext.Provider value={value}>
      {children}
      <FetchHelpDialog open={isOpen} onClose={close} restoreFocus={restoreFocus} />
    </FetchHelpContext.Provider>
  );
}
