// A card's Update button, which fast-forwards a branch that is only behind
// (ADR-0009). It shows only with Allow fast-forward on, and runs nothing until
// the user confirms a dialog that names the branch, the upstream and the
// number of commits. Main checks the repo again before it merges.

import * as AlertDialog from '@radix-ui/react-alert-dialog';
import * as stylex from '@stylexjs/stylex';
import { createContext, useContext, useEffect, useState } from 'react';
import { canFastForward } from '../../shared/canFastForward';
import type { FastForwardApi, RepoDetails } from '../../shared/types';
import { rowStyles } from './rowLayout';

const styles = stylex.create({
  // The button sits in the card's upstream row, which has a fixed height.
  row: {
    alignItems: 'center',
    display: 'flex',
    flexShrink: 0,
    fontSize: 13,
    gap: 8,
  },
  button: {
    font: 'inherit',
    paddingBlock: 2,
    paddingInline: 10,
  },
  overlay: {
    backgroundColor: 'rgba(0, 0, 0, 0.3)',
    inset: 0,
    position: 'fixed',
  },
  dialog: {
    backgroundColor: 'white',
    borderRadius: 8,
    boxShadow: '0 8px 24px rgba(0, 0, 0, 0.2)',
    display: 'flex',
    flexDirection: 'column',
    fontFamily: 'system-ui, sans-serif',
    gap: 12,
    left: '50%',
    maxWidth: 480,
    padding: 20,
    position: 'fixed',
    top: '50%',
    transform: 'translate(-50%, -50%)',
    width: '90vw',
  },
  title: {
    fontSize: 16,
    margin: 0,
  },
  text: {
    fontSize: 13,
    margin: 0,
  },
  actions: {
    display: 'flex',
    gap: 8,
    justifyContent: 'flex-end',
  },
  dialogButton: {
    font: 'inherit',
    paddingBlock: 6,
    paddingInline: 12,
  },
  // One line in the upstream row; `title` holds the whole text (ADR-0019 clause 2).
  error: {
    color: '#b00020',
    fontSize: 13,
    margin: 0,
  },
  note: {
    color: '#555',
    fontSize: 13,
    margin: 0,
  },
});

export interface FastForwardContextValue {
  api: FastForwardApi;
  /** The saved `allowFastForward` setting. */
  enabled: boolean;
  /** Called with the details main read after a successful update. */
  onUpdated(id: string, details: RepoDetails): void;
}

const FastForwardContext = createContext<FastForwardContextValue | null>(null);

/** Gives every `UpdateButton` below it the bridge, the setting and `onUpdated`. `App` passes them. */
export const FastForwardProvider = FastForwardContext.Provider;

export const FILTERS_NOTE =
  "Update is off for this repo: its own config defines a filter driver, so the app won't check files out.";
const FAILED_MESSAGE = 'Could not update the repo.';

export interface UpdateButtonProps {
  /** The entry's `id`, which is the repo's realpath. */
  id: string;
  name: string;
  details: RepoDetails;
}

export function UpdateButton({ id, name, details }: UpdateButtonProps) {
  const context = useContext(FastForwardContext);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The message described the repo as it was. New details replace it.
  useEffect(() => setError(null), [details]);

  if (context === null || !context.enabled) return null;
  const errorLine = error !== null && (
    <p role="alert" data-testid="update-error" title={error} {...stylex.props(styles.error, rowStyles.truncate)}>
      {error}
    </p>
  );
  const definesFilters = details.definesFilters === true;
  if (!canFastForward(details, definesFilters)) {
    if (definesFilters && canFastForward(details, false)) {
      return (
        <p data-testid="update-filters" title={FILTERS_NOTE} {...stylex.props(styles.note, rowStyles.truncate)}>
          {FILTERS_NOTE}
        </p>
      );
    }
    return errorLine || null;
  }
  // canFastForward guarantees a branch and an upstream.
  const branch = details.head.kind === 'branch' ? details.head.name : '';
  const { name: upstream, behind } = details.upstream!;
  const commits = behind === 1 ? '1 commit' : `${behind} commits`;
  const { api, onUpdated } = context;

  const confirm = () => {
    setBusy(true);
    setError(null);
    api.fastForward({ realpath: id }).then(
      (result) => {
        setBusy(false);
        setOpen(false);
        if (result.ok) onUpdated(id, result.details);
        else setError(result.message);
      },
      () => {
        setBusy(false);
        setOpen(false);
        setError(FAILED_MESSAGE);
      },
    );
  };

  return (
    <>
      <div {...stylex.props(styles.row)}>
        <AlertDialog.Root open={open} onOpenChange={(next) => !busy && setOpen(next)}>
          <AlertDialog.Trigger asChild>
            <button
              type="button"
              data-testid="update-button"
              aria-label={`Update ${name}`}
              {...stylex.props(styles.button)}
            >
              Update
            </button>
          </AlertDialog.Trigger>
          <AlertDialog.Portal>
            <AlertDialog.Overlay {...stylex.props(styles.overlay)} />
            <AlertDialog.Content {...stylex.props(styles.dialog)}>
              <AlertDialog.Title {...stylex.props(styles.title)}>Update {name}?</AlertDialog.Title>
              <AlertDialog.Description data-testid="update-confirm-text" {...stylex.props(styles.text)}>
                Fast-forward {branch} by {commits} to match {upstream}. This changes files in the repo.
              </AlertDialog.Description>
              <div {...stylex.props(styles.actions)}>
                <AlertDialog.Cancel asChild>
                  <button type="button" disabled={busy} {...stylex.props(styles.dialogButton)}>
                    Cancel
                  </button>
                </AlertDialog.Cancel>
                <button type="button" disabled={busy} onClick={confirm} {...stylex.props(styles.dialogButton)}>
                  Update
                </button>
              </div>
            </AlertDialog.Content>
          </AlertDialog.Portal>
        </AlertDialog.Root>
      </div>
      {errorLine}
    </>
  );
}
