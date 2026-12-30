// Moves a list of repos into one group, Ungrouped or a new group, in one call.
// Every call goes through `GroupsProvider`, which shows the Undo message when
// main accepts the change. The user writes group names, so they render only as text (ADR-0040
// clause 10).

import * as Dialog from '@radix-ui/react-dialog';
import * as stylex from '@stylexjs/stylex';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { MAX_GROUP_NAME_LENGTH, MAX_GROUPS, type GroupChangeResult, type GroupResult } from '../../shared/types';
import { controlStyles } from './controlStyles';
import { dialogStyles } from './dialogStyles';
import { useRepoGroups } from './GroupsProvider';

const styles = stylex.create({
  list: {
    borderColor: 'var(--color-border)',
    borderRadius: 'var(--radius-md)',
    borderStyle: 'solid',
    borderWidth: 1,
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-2)',
    margin: 0,
    minHeight: 0,
    overflowY: 'auto',
    paddingBlock: 'var(--space-3)',
    paddingInline: 'var(--space-5)',
  },
  legend: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-sm)',
    paddingInline: 'var(--space-2)',
  },
  option: {
    alignItems: 'center',
    cursor: 'pointer',
    display: 'flex',
    gap: 'var(--space-4)',
    minHeight: 'var(--row-height-md)',
  },
  name: {
    minWidth: 0,
    overflowWrap: 'anywhere',
  },
  newGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-2)',
  },
  row: {
    alignItems: 'center',
    display: 'flex',
    gap: 'var(--space-4)',
  },
  field: {
    flexGrow: 1,
    minWidth: 0,
  },
  error: {
    color: 'var(--color-status-error-fg)',
    fontSize: 'var(--font-size-md)',
    margin: 0,
  },
});

const button = [controlStyles.button, controlStyles.focusRing, dialogStyles.button] as const;

const FAILED_MESSAGE = 'Could not change the group. Try again.';

const MESSAGES: Record<Extract<GroupResult, { ok: false }>['error'], string> = {
  'invalid-name': `Enter a name of 1 to ${MAX_GROUP_NAME_LENGTH} characters.`,
  'duplicate-name': 'A group with that name already exists.',
  limit: `You can have at most ${MAX_GROUPS} groups.`,
  'unknown-group': 'That group no longer exists.',
  'unknown-repo': 'A repo is no longer in the scan.',
};

const repoCount = (count: number) => (count === 1 ? '1 repo' : `${count} repos`);

/** A repo the dialog moves. */
export interface RepoRef {
  realpath: string;
}

export interface MoveToGroupDialogProps {
  repos: readonly RepoRef[];
  open: boolean;
  /** Called with `false` on Cancel, Escape, a click outside, and a change that main accepts. */
  onOpenChange: (open: boolean) => void;
  /** Called only when main accepts the change, just before `onOpenChange(false)`. */
  onMoved?: (() => void) | undefined;
}

/**
 * Lists Ungrouped, then every group in stored order (ADR-0065 clause 1). Move
 * makes one `moveRepos` call with every repo, and Create and move one
 * `createGroupWithMembers` call. The dialog closes on `{ ok: true }`. A
 * refusal keeps it open with the error as text. After `unknown-repo` or
 * `unknown-group` it also loads the groups again (ADR-0040 clause 7). Closing
 * it makes no groups call.
 */
export function MoveToGroupDialog({ repos, open, onOpenChange, onMoved }: MoveToGroupDialogProps) {
  // The form remounts on each opening, so the in-flight flag lives here. A
  // reopened dialog then still blocks a second call while the first waits.
  // The ref blocks a second press before React re-renders with `busy`.
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const guard: Guard = async (step) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await step();
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay {...stylex.props(dialogStyles.overlay)} />
        <Dialog.Content
          aria-modal="true"
          aria-describedby={undefined}
          data-testid="move-to-group-dialog"
          {...stylex.props(dialogStyles.panel)}
        >
          {/* Inside Content, so each opening starts with no choice, name or error. */}
          <MoveToGroupForm
            repos={repos}
            busy={busy}
            guard={guard}
            onDone={() => {
              onMoved?.();
              onOpenChange(false);
            }}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** What the user picked: a group id, or `null` for Ungrouped. */
type Choice = { groupId: string | null };

/**
 * Runs `step` and keeps the dialog busy until it settles. If an earlier step
 * is still waiting, it skips `step` and resolves at once.
 */
type Guard = (step: () => Promise<void>) => Promise<void>;

function MoveToGroupForm({
  repos,
  busy,
  guard,
  onDone,
}: {
  repos: readonly RepoRef[];
  busy: boolean;
  guard: Guard;
  onDone: () => void;
}) {
  const { groups, reload, moveRepos, createGroupWithMembers } = useRepoGroups();
  const [choice, setChoice] = useState<Choice | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  // A reply that arrives after Cancel or Escape must not close or change anything.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const moveFormId = useId();
  const nameErrorId = useId();

  // A reload can drop the picked group. Move then has nothing to send.
  const picked =
    choice !== null && (choice.groupId === null || groups.some((group) => group.id === choice.groupId)) ? choice : null;
  const realpaths = () => repos.map((repo) => repo.realpath);

  /**
   * The reload runs inside `guard`, so neither button sends again until the
   * groups list it would read is fresh.
   */
  const run = (change: () => Promise<GroupChangeResult>, nameField: boolean) => {
    if (busy) return Promise.resolve();
    return guard(() => handle(change, nameField));
  };

  /** When `nameField` is true, refusals other than `unknown-group` and `unknown-repo` show under the New group field. */
  const handle = async (change: () => Promise<GroupChangeResult>, nameField: boolean) => {
    setError(null);
    setNameError(null);
    try {
      const result = await change();
      if (!mounted.current) return;
      if (result.ok) {
        onDone();
      } else if (result.error === 'unknown-group' || result.error === 'unknown-repo') {
        setError(MESSAGES[result.error]);
        // The refusal says why nothing moved, so a failed reload must not
        // replace it with the generic failure message.
        try {
          await reload();
        } catch (failure) {
          console.error('Could not load the repo groups', failure);
        }
      } else if (nameField) {
        setNameError(MESSAGES[result.error]);
      } else {
        setError(MESSAGES[result.error]);
      }
    } catch (failure) {
      console.error('Could not change the repo groups', failure);
      if (mounted.current) setError(FAILED_MESSAGE);
    }
  };

  const move = (event: FormEvent) => {
    event.preventDefault();
    if (picked === null) return;
    void run(() => moveRepos(realpaths(), picked.groupId), false);
  };
  const create = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim() === '') return;
    void run(() => createGroupWithMembers(name, realpaths()), true);
  };

  // Group keys carry a prefix, so no group id, not even the empty one a
  // hand-edited settings file can hold, shares Ungrouped's key.
  const radio = (groupId: string | null, label: string) => (
    <label key={groupId === null ? 'ungrouped' : `group:${groupId}`} {...stylex.props(styles.option)}>
      <input
        type="radio"
        name={moveFormId}
        checked={picked !== null && picked.groupId === groupId}
        onChange={() => setChoice({ groupId })}
        {...stylex.props(controlStyles.checkbox, controlStyles.focusRing)}
      />
      <span {...stylex.props(styles.name)}>{label}</span>
    </label>
  );

  return (
    <>
      <Dialog.Title {...stylex.props(dialogStyles.title)}>{`Move ${repoCount(repos.length)} to a group`}</Dialog.Title>
      <form id={moveFormId} onSubmit={move}>
        <fieldset {...stylex.props(styles.list)}>
          <legend {...stylex.props(styles.legend)}>Group</legend>
          {radio(null, 'Ungrouped')}
          {groups.map((group) => radio(group.id, group.name))}
        </fieldset>
      </form>
      <form onSubmit={create} {...stylex.props(styles.newGroup)}>
        <div {...stylex.props(styles.row)}>
          <input
            type="text"
            aria-label="New group"
            placeholder="New group"
            aria-invalid={nameError !== null}
            aria-describedby={nameError === null ? undefined : nameErrorId}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setNameError(null);
            }}
            {...stylex.props(controlStyles.field, controlStyles.focusRing, styles.field)}
          />
          <button type="submit" disabled={busy || name.trim() === ''} {...stylex.props(...button)}>
            Create and move
          </button>
        </div>
        {nameError !== null && (
          <p id={nameErrorId} role="alert" data-testid="new-group-error" {...stylex.props(styles.error)}>
            {nameError}
          </p>
        )}
      </form>
      {error !== null && (
        <p role="alert" data-testid="move-error" {...stylex.props(styles.error)}>
          {error}
        </p>
      )}
      <div {...stylex.props(dialogStyles.actions)}>
        <Dialog.Close asChild>
          <button type="button" {...stylex.props(...button)}>
            Cancel
          </button>
        </Dialog.Close>
        <button
          type="submit"
          form={moveFormId}
          disabled={busy || picked === null}
          {...stylex.props(...button, controlStyles.primary)}
        >
          Move
        </button>
      </div>
    </>
  );
}
