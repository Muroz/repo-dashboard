// Starts a version 1 action as a job from the user's press (ADR-0058 clause 5,
// ADR-0062 clause 8). An action with confirmation text, input fields or preset
// input opens one dialog. The dialog shows the confirmation text first. Next it
// shows a read-only label and value pair for each field that the target's
// preset input fills. Then it shows the other fields, built from the same
// controls as plugin settings. Cancel and Run buttons come last. Run stays disabled until every field has a value (ADR-0062
// clause 9) and while a request is out. `runAction` is called once, only when
// Run is pressed; closing the dialog calls nothing (ADR-0057 clause 6). An
// action with no confirmation, no fields and no preset input runs on the
// press. A `{ run, input }` target's preset input goes in the request as `presetInput`,
// unchanged and apart from the form values: main checks it again and merges
// the two (ADR-0061 clauses 8 and 9). A `{ page }` target's button opens no
// dialog: a press calls `openPage`, one request at a time, and reports a
// `STALE` reply or a rejection to the caller.
//
// When `runAction` starts a job, the button adds the job to the jobs store and
// then calls `onOpenJob` with its id (ADR-0062 clause 10). Main answers
// `DUPLICATE`, with the existing job's id, when a running or waiting job with
// the same input exists (ADR-0057 clause 10). The button then calls `onOpenJob`
// with that id, adds nothing to the store and sends nothing more. A reply that arrives after the button
// unmounted still adds a started job to the store, but calls neither
// `onOpenJob` nor `onStale`, so the user stays where they went. An action with
// no inputs shows Open in place of its button while the jobs store holds a
// running or waiting job for it.
//
// A `STALE` reply closes the dialog and goes to `onStale` when the caller
// gives one. Any other failed reply, a `STALE` one with no `onStale`, or a
// rejected request replaces the dialog's confirmation, form and Run button
// with the error card and a Close button. An action that runs on the press
// shows its errors the same way. Neither path sends the request again.
//
// The dialog is modal, so nothing here changes
// the height of the card slot that holds the button (ADR-0049 clause 9).
// Labels, confirmation text, field text and preset values come from the plugin
// and are hostile (ADR-0058 clause 16, ADR-0061 clause 9). They render as React
// text children, a preset value through `String`; the
// button label also goes in the button's `title`, the declared action label
// in Open's `title` and `aria-label`, and the field controls put labels where
// `PluginFields.tsx` says.

import * as Dialog from '@radix-ui/react-dialog';
import * as stylex from '@stylexjs/stylex';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { fitsSettingField } from '../../shared/pluginSettings';
import type {
  PluginAction,
  PluginJobsApi,
  PluginRunResult,
  PluginSettingValue,
  PluginStatus,
  RunActionResult,
} from '../../shared/types';
import { controlStyles } from '../components/controlStyles';
import { dialogStyles } from '../components/dialogStyles';
import { initialJobsState, useJobsStore, type JobsState, type JobsStore } from '../store/jobsStore';
import { PluginField, type SaveField } from './PluginFields';
import { PluginErrorCard, type FailedPluginRunResult } from './PluginErrorCard';

const styles = stylex.create({
  fields: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-4)',
    minHeight: 0,
    overflowY: 'auto',
  },
  text: {
    overflowWrap: 'anywhere',
    whiteSpace: 'pre-wrap',
  },
  preset: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-2)',
    margin: 0,
  },
  presetLabel: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-md)',
  },
  presetValue: {
    fontSize: 'var(--font-size-md)',
    margin: 0,
  },
});

/** What the button needs from a describe's action. */
export type PluginActionDescriptor = Pick<PluginAction, 'id' | 'label' | 'confirm' | 'inputs'>;

/** A button for a `{ run }` or `{ run, input }` target, or one for a `{ page }` target. */
export type PluginActionButtonProps = RunTargetProps | PageTargetProps;

/** A `{ page }` target's button. Showing the page is the caller's job. */
export interface PageTargetProps {
  buttonLabel: string;
  /** Asks main for the page and resolves to its reply. */
  openPage(): Promise<PluginRunResult<PluginStatus>>;
  /** Called with the `STALE` reply, or with `PAGE_REQUEST_FAILED` when `openPage` rejects. Other replies call nothing. */
  onStale(failure: FailedPluginRunResult): void;
  buttonStyle?: stylex.StyleXStyles;
}

/** A `{ run }` or `{ run, input }` target's button, which may open the confirmation and form dialog. */
export interface RunTargetProps {
  pluginPath: string;
  action: PluginActionDescriptor;
  /**
   * Text for the button itself, such as a `status` card action's label. The
   * dialog and Open's `aria-label` always use `action.label`, the label the
   * user saw on the review screen. Defaults to `action.label`.
   */
  buttonLabel?: string;
  /** The repo's realpath for a repo-scope action, `null` for a no-repo one. */
  repo: string | null;
  runAction: PluginJobsApi['runAction'];
  /**
   * Called with the job id that `runAction` returns, as a started job or as
   * `DUPLICATE`, and with the running job's id when the user presses Open.
   * Never called once the button has unmounted.
   */
  onOpenJob(jobId: string): void;
  /** Extra styles for the trigger and the Open control, such as the card slot's link look. */
  buttonStyle?: stylex.StyleXStyles;
  /**
   * The `input` of a `{ run, input }` target, as the plugin printed it. The
   * button sends it as the request's `presetInput`, next to the form values,
   * and main checks it again before it merges the two (ADR-0061 clauses 8 and 9).
   */
  presetInput?: Record<string, PluginSettingValue> | undefined;
  /**
   * Called with the `STALE` reply when `runAction` returns one. With it, the
   * dialog closes and the caller shows the error; without it, the dialog
   * shows the error card.
   */
  onStale?(failure: FailedPluginRunResult): void;
}

/**
 * The id of a `running` or `waiting` job that the user started from this
 * action on this repo (or on no repo), or `null` when the store holds none.
 */
export function activeJobFor(
  jobs: JobsState,
  pluginPath: string,
  actionId: string,
  repo: string | null,
): string | null {
  for (const { job } of jobs.jobs.values()) {
    if (job.pluginPath !== pluginPath || job.actionId !== actionId || job.repo !== repo) continue;
    if (job.state === 'running' || job.state === 'waiting') return job.jobId;
  }
  return null;
}

/** The reply to show in the error card, for a failed `runAction` that is not `DUPLICATE`. */
function failureOf(reply: Exclude<RunActionResult, { ok: true } | { kind: 'DUPLICATE' }>): FailedPluginRunResult {
  if (reply.kind === 'FAILED') return reply.error;
  return { ok: false, kind: reply.kind, message: reply.message, stderr: '' };
}

const RUN_THREW: FailedPluginRunResult = {
  ok: false,
  kind: 'SPAWN',
  message: 'The app could not ask for the action to start. Try again.',
  stderr: '',
};

const noJobs = (): JobsState => initialJobsState;
const noSubscribe = (): (() => void) => () => {};

function useJobsState(store: JobsStore | null): JobsState {
  return useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.getState ?? noJobs);
}

type Fields = NonNullable<PluginActionDescriptor['inputs']>;

/**
 * The form's starting values. A `select` with a `default` starts at it
 * (ADR-0062 clause 9). An unticked checkbox reads as `false`, so each boolean
 * input starts as `false` and can be submitted untouched. Other inputs start
 * unset.
 */
function initialValues(fields: Fields): Record<string, PluginSettingValue> {
  const values: Record<string, PluginSettingValue> = {};
  for (const field of fields) {
    if (field.type === 'boolean') values[field.id] = false;
    else if (field.type === 'select' && typeof field.default === 'string') values[field.id] = field.default;
  }
  return values;
}

/** Splits the declared fields into those the preset input fills and those the user fills. */
function splitPresetFields(
  fields: Fields,
  presetInput: Record<string, PluginSettingValue> | undefined,
): { preset: Fields; form: Fields } {
  if (presetInput === undefined) return { preset: [], form: fields };
  return {
    preset: fields.filter((field) => Object.hasOwn(presetInput, field.id)),
    form: fields.filter((field) => !Object.hasOwn(presetInput, field.id)),
  };
}

type Step = 'idle' | 'open' | 'failed';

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

function PageTargetButton({ buttonLabel, openPage, onStale, buttonStyle }: PageTargetProps) {
  const [opening, setOpening] = useState(false);
  // Set on the press that asks for the page, so a second press can't ask again before the reply.
  const sending = useRef(false);
  const press = async () => {
    if (sending.current) return;
    sending.current = true;
    setOpening(true);
    try {
      const reply = await openPage();
      if (!reply.ok && reply.kind === 'STALE') onStale(reply);
    } catch (error) {
      console.error('Could not open a plugin page', error);
      onStale(PAGE_REQUEST_FAILED);
    } finally {
      sending.current = false;
      setOpening(false);
    }
  };
  return (
    <button
      type="button"
      title={buttonLabel}
      disabled={opening}
      onClick={() => void press()}
      {...stylex.props(controlStyles.quiet, controlStyles.focusRing, buttonStyle)}
    >
      {buttonLabel}
    </button>
  );
}

function RunTargetButton({
  pluginPath,
  action,
  buttonLabel = action.label,
  repo,
  runAction,
  onOpenJob,
  buttonStyle,
  presetInput,
  onStale,
}: RunTargetProps) {
  const store = useJobsStore();
  const jobs = useJobsState(store);
  const fields = action.inputs ?? [];
  const { preset: presetFields, form: formFields } = splitPresetFields(fields, presetInput);
  const hasForm = fields.length > 0 || presetInput !== undefined;

  const [step, setStep] = useState<Step>('idle');
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState<FailedPluginRunResult | null>(null);
  // Seeded from every declared field, not only today's form fields: the preset
  // input can change between renders, and a field it stops filling must still
  // start at its default. Run sends only the form fields' values.
  const [values, setValues] = useState(() => initialValues(fields));
  // The text and number controls hand over their value on blur, just before a
  // click on Run lands, so Run reads this ref rather than a stale render's
  // `values`.
  const valuesRef = useRef<Record<string, PluginSettingValue>>(values);
  // Set on the press that sends `runAction`, so a second press can't send it
  // again before the first reply.
  const sending = useRef(false);
  // In development, StrictMode runs this effect, its cleanup and the effect
  // again, so the effect sets the flag back to true after the cleanup cleared it.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const save: SaveField = async (fieldId, value) => {
    valuesRef.current = { ...valuesRef.current, [fieldId]: value };
    setValues(valuesRef.current);
    return null;
  };

  const reset = () => {
    setStep('idle');
    setFailure(null);
    valuesRef.current = initialValues(fields);
    setValues(valuesRef.current);
  };

  const submit = async (input: Record<string, PluginSettingValue>) => {
    if (sending.current) return;
    sending.current = true;
    setSubmitting(true);
    try {
      const reply = await runAction({
        pluginPath,
        actionId: action.id,
        repo,
        input,
        ...(presetInput === undefined ? {} : { presetInput }),
      });
      // The store keeps the started job even when the button has gone, so the
      // job still shows in the Jobs view and the card slot.
      if (reply.ok) store?.runReplied(reply);
      if (!mounted.current) return;
      if (reply.ok || reply.kind === 'DUPLICATE') {
        reset();
        onOpenJob(reply.jobId);
      } else if (reply.kind === 'STALE' && onStale !== undefined) {
        reset();
        onStale(failureOf(reply));
      } else {
        setFailure(failureOf(reply));
        setStep('failed');
      }
    } catch (error) {
      console.error('Could not start a plugin action', error);
      if (!mounted.current) return;
      setFailure(RUN_THREW);
      setStep('failed');
    } finally {
      sending.current = false;
      if (mounted.current) setSubmitting(false);
    }
  };

  const press = () => {
    if (action.confirm !== undefined || hasForm) setStep('open');
    else void submit({});
  };

  const run = () => {
    const input = valuesRef.current;
    if (!formFields.every((field) => fitsSettingField(field, input[field.id]))) return;
    // Send the value of every declared input that the preset input leaves out,
    // and nothing else. Main merges the preset input in after its own check.
    void submit(Object.fromEntries(formFields.map((field) => [field.id, input[field.id]!])));
  };

  const openJobId = fields.length === 0 ? activeJobFor(jobs, pluginPath, action.id, repo) : null;

  const formReady = formFields.every((field) => fitsSettingField(field, values[field.id]));

  return (
    <>
      {openJobId !== null ? (
        <button
          type="button"
          aria-label={`Open ${action.label}`}
          title={action.label}
          onClick={() => onOpenJob(openJobId)}
          {...stylex.props(controlStyles.quiet, controlStyles.focusRing, buttonStyle)}
        >
          Open
        </button>
      ) : (
        <button
          type="button"
          title={buttonLabel}
          disabled={submitting}
          onClick={press}
          {...stylex.props(controlStyles.quiet, controlStyles.focusRing, buttonStyle)}
        >
          {buttonLabel}
        </button>
      )}
      <Dialog.Root
        open={step !== 'idle'}
        onOpenChange={(open) => {
          if (!open && !submitting) reset();
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay {...stylex.props(dialogStyles.overlay)} />
          <Dialog.Content aria-modal="true" aria-describedby={undefined} {...stylex.props(dialogStyles.panel)}>
            <Dialog.Title {...stylex.props(dialogStyles.title, styles.text)}>{action.label}</Dialog.Title>
            {step === 'open' && action.confirm !== undefined && (
              <p {...stylex.props(dialogStyles.text, styles.text)}>{action.confirm}</p>
            )}
            {step === 'open' && hasForm && (
              <div role="group" aria-label="Action input" {...stylex.props(styles.fields)}>
                {presetFields.length > 0 && presetInput !== undefined && (
                  <dl aria-label="Preset input" {...stylex.props(styles.preset)}>
                    {presetFields.map((field) => (
                      <div key={field.id}>
                        <dt {...stylex.props(styles.presetLabel, styles.text)}>{field.label}</dt>
                        <dd {...stylex.props(styles.presetValue, styles.text)}>{String(presetInput[field.id])}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                {formFields.map((field) => (
                  <PluginField
                    key={field.id}
                    field={field}
                    value={Object.hasOwn(values, field.id) ? values[field.id] : undefined}
                    save={save}
                  />
                ))}
              </div>
            )}
            {step === 'failed' && failure !== null && <PluginErrorCard result={failure} />}
            <div {...stylex.props(dialogStyles.actions)}>
              {step === 'failed' ? (
                <Dialog.Close asChild>
                  <button type="button" {...stylex.props(controlStyles.button, controlStyles.focusRing, dialogStyles.button)}>
                    Close
                  </button>
                </Dialog.Close>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={reset}
                    {...stylex.props(controlStyles.button, controlStyles.focusRing, dialogStyles.button)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={submitting || !formReady}
                    onClick={run}
                    {...stylex.props(controlStyles.primary, controlStyles.focusRing, dialogStyles.button)}
                  >
                    Run
                  </button>
                </>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
