// A card's Update button, which fast-forwards a branch that is only behind
// (ADR-0009). It shows only with Allow fast-forward on, and runs nothing until
// the user confirms a dialog that names the branch, the upstream and the
// number of commits. Main checks the repo again before it merges.

import * as AlertDialog from '@radix-ui/react-alert-dialog';
import * as stylex from '@stylexjs/stylex';
import { createContext, useContext, useEffect, useState } from 'react';
import { canFastForward } from '../../shared/canFastForward';
import type { FastForwardApi, RepoDetails } from '../../shared/types';
import { controlStyles } from './controlStyles';
import { rowStyles } from './rowLayout';

const styles = stylex.create({
  // The button sits in the card's upstream row, which has a fixed height.
  row: {
    alignItems: 'center',
    display: 'flex',
    flexShrink: 0,
    fontSize: 'var(--font-size-md)',
    gap: 'var(--space-4)',
  },
  // A later task restyles the dialog. For now these only swap its literals for tokens.
  overlay: {
    backgroundColor: 'var(--color-overlay)',
    inset: 0,
    position: 'fixed',
  },
  dialog: {
    backgroundColor: 'var(--color-surface-raised)',
    borderRadius: 'var(--radius-lg)',
    boxShadow: 'var(--shadow-lg)',
    color: 'var(--color-text)',
    display: 'flex',
    flexDirection: 'column',
    fontFamily: 'var(--font-family-sans)',
    gap: 'var(--space-5)',
    left: '50%',
    maxWidth: 480,
    padding: 'var(--space-7)',
    position: 'fixed',
    top: '50%',
    transform: 'translate(-50%, -50%)',
    width: '90vw',
  },
  title: {
    fontSize: 'var(--font-size-lg)',
    fontWeight: 'var(--font-weight-semibold)',
    margin: 0,
  },
  text: {
    fontSize: 'var(--font-size-md)',
    margin: 0,
  },
  actions: {
    display: 'flex',
    gap: 'var(--space-4)',
    justifyContent: 'flex-end',
  },
  dialogButton: {
    fontSize: 'var(--font-size-md)',
    paddingBlock: 'var(--space-3)',
    paddingInline: 'var(--space-5)',
  },
  // One line in the upstream row; `title` holds the whole text (ADR-0019 clause 2).
  error: {
    color: 'var(--color-status-error-fg)',
    fontSize: 'var(--font-size-md)',
    margin: 0,
  },
  note: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-md)',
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
              {...stylex.props(controlStyles.button, controlStyles.focusRing)}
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
                  <button
                    type="button"
                    disabled={busy}
                    {...stylex.props(controlStyles.button, controlStyles.focusRing, styles.dialogButton)}
                  >
                    Cancel
                  </button>
                </AlertDialog.Cancel>
                <button
                  type="button"
                  disabled={busy}
                  onClick={confirm}
                  {...stylex.props(controlStyles.button, controlStyles.primary, controlStyles.focusRing, styles.dialogButton)}
                >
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
