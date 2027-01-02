// A plugin action's button, in the card slot, a page's action row or a job's
// next steps. A `{ run }` or `{ run, input }` target's button goes through
// `useRunTarget` in `runTarget.tsx`, which owns the dialog, the request and
// the reply, and shows Open in place of the button while the jobs store holds
// a running or waiting job for an action with no inputs. A `{ page }`
// target's button opens no dialog: a press calls `openPage`, one request at a
// time, and reports a `STALE` reply or a rejection to the caller.
//
// Outside the card slot, every control renders through the shared `Button`
// with the caller's `variant` and `size` (ADR-0076 clause 17). With
// `inCardSlot`, it renders `SlotActionButton` in the slot's own look, and the
// caller passes no variant.
//
// The button label comes from the plugin and is hostile (ADR-0058 clause 16).
// It renders as a React text child and also goes in the button's `title`; the
// declared action label goes in Open's `title` and `aria-label`.

import * as stylex from '@stylexjs/stylex';
import { useRef, useState, type ButtonHTMLAttributes } from 'react';
import type { PluginRunResult, PluginStatus } from '../../shared/types';
import { Button, type ButtonProps } from '../components/patterns/Button';
import { SlotActionButton } from '../components/repoCard/CardSlotButtons';
import type { FailedPluginRunResult } from './PluginErrorCard';
import { useRunTarget, type RunTargetOptions } from './runTarget';

export { activeJobFor, type PluginActionDescriptor } from './runTarget';

/** Where the button draws: in the card slot, or as a `Button` with a required variant. */
export type PluginActionLook =
  | { inCardSlot: true }
  | {
      inCardSlot?: false | undefined;
      /** The `Button` variant. It also goes in the button's `data-variant`. */
      variant: ButtonProps['variant'];
      size?: ButtonProps['size'];
    };

/** A button for a `{ run }` or `{ run, input }` target, or one for a `{ page }` target. */
export type PluginActionButtonProps = (RunTargetProps | PageTargetProps) & PluginActionLook;

/** A `{ page }` target's button. Showing the page is the caller's job. */
export interface PageTargetProps {
  buttonLabel: string;
  /** Asks main for the page and resolves to its reply, or to `null` when the page it showed asks main itself. */
  openPage(): Promise<PluginRunResult<PluginStatus> | null>;
  /** Called with the `STALE` reply, or with `PAGE_REQUEST_FAILED` when `openPage` rejects. Other replies and `null` call nothing. */
  onStale(failure: FailedPluginRunResult): void;
}

/** A `{ run }` or `{ run, input }` target's button, which may open the confirmation and form dialog. */
export interface RunTargetProps extends RunTargetOptions {
  /**
   * Text for the button itself, such as a `status` card action's label. The
   * dialog and Open's `aria-label` always use `action.label`, the label the
   * user saw on the review screen. Defaults to `action.label`.
   */
  buttonLabel?: string;
  /**
   * Called with the job id that `runAction` returns, as a started job or as
   * `DUPLICATE`, and with the running job's id when the user presses Open.
   * Never called with a reply that arrives after the button has unmounted.
   */
  onOpenJob(jobId: string): void;
}

// Fixed text, so it never repeats what the rejection held.
export const PAGE_REQUEST_FAILED: FailedPluginRunResult = {
  ok: false,
  kind: 'SPAWN',
  message: 'The app could not ask main to open this plugin page.',
  stderr: '',
};

export function PluginActionButton(props: PluginActionButtonProps) {
  return 'openPage' in props ? <PageTargetButton {...props} /> : <RunTargetButton {...props} />;
}

const styles = stylex.create({
  // A long plugin label wraps inside its row rather than widening it.
  wrap: {
    maxWidth: '100%',
    overflowWrap: 'anywhere',
  },
});

/** Only the look props, so a target's own props never reach the button element. */
function lookOf(props: PluginActionLook): PluginActionLook {
  if (props.inCardSlot === true) return { inCardSlot: true };
  return props.size === undefined ? { variant: props.variant } : { variant: props.variant, size: props.size };
}

type ActionControlProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'style' | 'className'> & {
  look: PluginActionLook;
};

/** The one button element each target renders: the card slot's own, or a `Button` in the given variant. */
function ActionControl({ look, ...props }: ActionControlProps) {
  if (look.inCardSlot === true) return <SlotActionButton {...props} />;
  return (
    <Button
      {...props}
      variant={look.variant}
      {...(look.size === undefined ? {} : { size: look.size })}
      data-variant={look.variant}
      {...stylex.props(styles.wrap)}
    />
  );
}

function PageTargetButton(props: PageTargetProps & PluginActionLook) {
  const { buttonLabel, openPage, onStale } = props;
  const look = lookOf(props);
  const [opening, setOpening] = useState(false);
  // Set on the press that asks for the page, so a second press can't ask again before the reply.
  const sending = useRef(false);
  const press = async () => {
    if (sending.current) return;
    sending.current = true;
    setOpening(true);
    try {
      const reply = await openPage();
      if (reply !== null && !reply.ok && reply.kind === 'STALE') onStale(reply);
    } catch (error) {
      console.error('Could not open a plugin page', error);
      onStale(PAGE_REQUEST_FAILED);
    } finally {
      sending.current = false;
      setOpening(false);
    }
  };
  return (
    <ActionControl look={look} type="button" title={buttonLabel} disabled={opening} onClick={() => void press()}>
      {buttonLabel}
    </ActionControl>
  );
}

function RunTargetButton(props: RunTargetProps & PluginActionLook) {
  const { buttonLabel, pluginPath, action, repo, runAction, onOpenJob, presetInput, onStale } = props;
  const look = lookOf(props);
  const label = buttonLabel ?? action.label;
  const { press, submitting, openJobId, dialog } = useRunTarget({
    pluginPath,
    action,
    repo,
    runAction,
    onOpenJob,
    ...(presetInput === undefined ? {} : { presetInput }),
    ...(onStale === undefined ? {} : { onStale }),
  });

  return (
    <>
      {openJobId !== null ? (
        <ActionControl
          look={look}
          type="button"
          aria-label={`Open ${action.label}`}
          title={action.label}
          onClick={() => onOpenJob(openJobId)}
        >
          Open
        </ActionControl>
      ) : (
        <ActionControl
          look={look}
          type="button"
          title={label}
          disabled={submitting}
          onClick={press}
        >
          {label}
        </ActionControl>
      )}
      {dialog}
    </>
  );
}
