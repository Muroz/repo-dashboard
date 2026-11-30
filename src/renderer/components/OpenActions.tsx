import * as stylex from '@stylexjs/stylex';
import { createContext, useContext, useRef, useState } from 'react';
import type { OpenResult, OpenersApi } from '../../shared/types';

const styles = stylex.create({
  actions: {
    alignItems: 'center',
    display: 'flex',
    flexWrap: 'wrap',
    gap: 6,
  },
  button: {
    font: 'inherit',
    fontSize: 12,
    paddingBlock: 2,
    paddingInline: 8,
  },
  primary: {
    fontWeight: 600,
  },
  message: {
    color: '#b00020',
    fontSize: 12,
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
  /** The repo or worktree path exactly as the scan sent it. Main accepts no other. */
  path: string;
  /** Names the folder in the button labels, for screen readers. */
  label: string;
}

/** Shows the Open in VS Code, Reveal in Finder and Open Terminal buttons for one folder. */
export function OpenActions({ path, label }: OpenActionsProps) {
  const openers = useContext(OpenersContext);
  if (openers === null) throw new Error('OpenActions needs an OpenersProvider');
  const [message, setMessage] = useState<string | null>(null);
  const latestRequest = useRef(0);

  const run = (open: (p: string) => Promise<OpenResult>) => {
    const request = ++latestRequest.current;
    // A slow earlier click must not overwrite the message from a newer one.
    const show = (text: string | null) => {
      if (request === latestRequest.current) setMessage(text);
    };
    setMessage(null);
    open(path).then(
      (result) => show(result.ok ? null : FAILURE_MESSAGES[result.code]),
      () => show(FAILURE_MESSAGES.FAILED),
    );
  };

  return (
    <div data-testid="open-actions" {...stylex.props(styles.actions)}>
      <button
        type="button"
        aria-label={`Open ${label} in VS Code`}
        {...stylex.props(styles.button, styles.primary)}
        onClick={() => run((p) => openers.openInVSCode(p))}
      >
        Open
      </button>
      <button
        type="button"
        aria-label={`Reveal ${label} in Finder`}
        {...stylex.props(styles.button)}
        onClick={() => run((p) => openers.revealInFinder(p))}
      >
        Finder
      </button>
      <button
        type="button"
        aria-label={`Open ${label} in Terminal`}
        {...stylex.props(styles.button)}
        onClick={() => run((p) => openers.openTerminal(p))}
      >
        Terminal
      </button>
      {message !== null && (
        <span role="alert" {...stylex.props(styles.message)}>
          {message}
        </span>
      )}
    </div>
  );
}
