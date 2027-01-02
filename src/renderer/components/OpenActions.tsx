import * as stylex from '@stylexjs/stylex';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { OpenResult, OpenTarget, OpenersApi } from '../../shared/types';
import { IconButton } from './IconButton';
import { FolderOpenIcon, TerminalIcon } from './icons';
import { Button } from './patterns/Button';
import { rowStyles } from './rowLayout';

const styles = stylex.create({
  actions: {
    alignItems: 'center',
    display: 'flex',
    flexWrap: 'wrap',
    gap: 'var(--space-item)',
  },
  // The card header is one fixed-height row, so a long message cuts there
  // instead of wrapping over the row below (ADR-0019 clause 2).
  oneLine: {
    flexWrap: 'nowrap',
    minWidth: 0,
  },
  message: {
    color: 'var(--color-status-error-fg)',
    fontSize: 'var(--font-size-sm)',
  },
});

const OpenersContext = createContext<OpenersApi | null>(null);

/** Gives every `OpenActions` below it the bridge calls to use. `App` passes the preload API. */
export const OpenersProvider = OpenersContext.Provider;

export const INSTALL_CODE_MESSAGE =
  "VS Code's code command is not installed. Open VS Code, then run Command Palette → 'Shell Command: Install code command in PATH'.";

const FAILURE_MESSAGES: Record<Exclude<OpenResult, { ok: true }>['code'], string> = {
  ENOENT: INSTALL_CODE_MESSAGE,
  UNKNOWN_PATH: 'This folder is not in the current scan. Refresh and try again.',
  FAILED: 'Could not open this folder.',
};

export interface OpenActionsProps {
  /**
   * A repo path exactly as the scan sent it, or a worktree's `WorktreeRef`.
   * A worktree row sends the ref, never the path, so main resolves and checks
   * the path itself (ADR-0020 clause 8).
   */
  target: OpenTarget;
  /**
   * Names the folder for screen readers: in the Open in VS Code name, and as
   * the Finder and Terminal buttons' description.
   */
  label: string;
  /** The Finder and Terminal icon buttons: `md` (32px) on a repo card, `sm` (28px) on a worktree row. */
  size: 'md' | 'sm';
  disabled?: boolean | undefined;
  /** An error from another control that shares this error line. The newest error shows. */
  error?: string | undefined;
  /** Called when an open action starts, which clears the error line. */
  onClearError?: () => void;
}

/** Shows the Open in VS Code, Reveal in Finder and Open Terminal buttons for one folder. */
export function OpenActions({ target, label, size, disabled, error, onClearError }: OpenActionsProps) {
  const openers = useContext(OpenersContext);
  if (openers === null) throw new Error('OpenActions needs an OpenersProvider');
  const [message, setMessage] = useState<string | null>(null);
  const latestRequest = useRef(0);
  useEffect(() => {
    if (error !== undefined) setMessage(null);
  }, [error]);
  const shown = message ?? error;

  const run = (open: (t: OpenTarget) => Promise<OpenResult>) => {
    const request = ++latestRequest.current;
    // A slow earlier click must not overwrite the message from a newer one.
    const show = (text: string | null) => {
      if (request === latestRequest.current) setMessage(text);
    };
    setMessage(null);
    onClearError?.();
    open(target).then(
      (result) => show(result.ok ? null : FAILURE_MESSAGES[result.code]),
      () => show(FAILURE_MESSAGES.FAILED),
    );
  };

  return (
    <div data-testid="open-actions" {...stylex.props(styles.actions, size === 'md' && styles.oneLine)}>
      {/* Every card and worktree row repeats Open, so it is never the view's
          one primary (ADR-0076 clauses 13 and 14). */}
      <Button
        variant={size === 'md' ? 'secondary' : 'quiet'}
        size={size === 'md' ? 'default' : 'small'}
        aria-label={`Open ${label} in VS Code`}
        disabled={disabled}
        onClick={() => run((t) => openers.openInVSCode(t))}
      >
        Open
      </Button>
      <IconButton
        icon={FolderOpenIcon}
        size={size}
        label="Reveal in Finder"
        description={label}
        disabled={disabled ?? false}
        onClick={() => run((t) => openers.revealInFinder(t))}
      />
      <IconButton
        icon={TerminalIcon}
        size={size}
        label="Open Terminal"
        description={label}
        disabled={disabled ?? false}
        onClick={() => run((t) => openers.openTerminal(t))}
      />
      {shown !== undefined && (
        <span
          role="alert"
          title={shown}
          {...stylex.props(styles.message, size === 'md' && rowStyles.fit, size === 'md' && rowStyles.truncate)}
        >
          {shown}
        </span>
      )}
    </div>
  );
}
