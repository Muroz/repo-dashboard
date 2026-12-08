// The app's control for each plugin field type in `describe.schema.json`.
// Plugin settings in Settings and an action's input form both draw their
// fields here, so the two always match (ADR-0058 clause 4).
//
// Labels, help text and options come from the plugin and are hostile
// (ADR-0049 clause 16). They appear as React text children, and the select
// also puts option labels in `title` and the field label in `aria-label`.
// None of them is ever parsed as markup.

import * as stylex from '@stylexjs/stylex';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { PluginSettingField, PluginSettingValue } from '../../shared/types';
import { controlStyles } from '../components/controlStyles';
import { Select } from '../components/Select';

const styles = stylex.create({
  field: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-2)',
  },
  row: {
    alignItems: 'center',
    display: 'flex',
    gap: 'var(--space-4)',
  },
  label: {
    fontSize: 'var(--font-size-md)',
    overflowWrap: 'anywhere',
  },
  input: {
    flexGrow: 1,
  },
  help: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-md)',
    margin: 0,
    overflowWrap: 'anywhere',
  },
  error: {
    color: 'var(--color-status-error-fg)',
    fontSize: 'var(--font-size-md)',
    margin: 0,
  },
});

const input = [controlStyles.field, controlStyles.focusRing, styles.input] as const;

/**
 * Takes a field's new value. Resolves to an error message to show under the
 * field, or `null` when the value was taken.
 */
export type SaveField = (fieldId: string, value: PluginSettingValue) => Promise<string | null>;

export interface PluginFieldProps {
  field: PluginSettingField;
  value: PluginSettingValue | undefined;
  save: SaveField;
}

type FieldProps = PluginFieldProps;

/** A text or number input that saves on Enter or when it loses focus. */
function TextField({ field, value, save, numeric }: FieldProps & { numeric: boolean }) {
  const stored = value === undefined ? '' : String(value);
  const [draft, setDraft] = useState(stored);
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();
  const helpId = useId();
  const errorId = useId();

  // The draft being saved. Enter then blur commits twice before `stored`
  // changes, so the second commit of the same draft does nothing.
  const saving = useRef<string | null>(null);

  useEffect(() => setDraft(stored), [stored]);

  const commit = async () => {
    if (draft === stored || draft === saving.current) return;
    let value: PluginSettingValue = draft;
    if (numeric) {
      value = Number(draft);
      if (draft.trim() === '' || !Number.isFinite(value)) {
        setError('Enter a number.');
        return;
      }
    }
    const sent = draft;
    saving.current = sent;
    try {
      const failure = await save(field.id, value);
      setError(failure);
      // A number saves in its own form, so "12.0" shows as "12" once saved,
      // and the next blur finds the draft equal to the stored value.
      if (failure === null) setDraft((current) => (current === sent ? String(value) : current));
    } finally {
      saving.current = null;
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void commit();
  };

  const describedBy = [field.description === undefined ? null : helpId, error === null ? null : errorId]
    .filter((id) => id !== null)
    .join(' ');

  return (
    <form onSubmit={submit} {...stylex.props(styles.field)}>
      <label htmlFor={inputId} {...stylex.props(styles.label)}>
        {field.label}
      </label>
      <input
        id={inputId}
        type={numeric ? 'number' : 'text'}
        value={draft}
        aria-invalid={error !== null}
        aria-describedby={describedBy === '' ? undefined : describedBy}
        onChange={(event) => {
          setDraft(event.target.value);
          setError(null);
        }}
        onBlur={() => void commit()}
        {...stylex.props(...input)}
      />
      <FieldHelp id={helpId} text={field.description} />
      <FieldError id={errorId} error={error} />
    </form>
  );
}

function BooleanField({ field, value, save }: FieldProps) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const helpId = useId();

  const toggle = async (on: boolean) => {
    setBusy(true);
    setError(await save(field.id, on));
    setBusy(false);
  };

  return (
    <div {...stylex.props(styles.field)}>
      <label {...stylex.props(styles.row, styles.label)}>
        <input
          type="checkbox"
          role="switch"
          checked={value === true}
          disabled={busy}
          aria-describedby={field.description === undefined ? undefined : helpId}
          onChange={(event) => void toggle(event.target.checked)}
          {...stylex.props(controlStyles.checkbox, controlStyles.focusRing)}
        />
        {field.label}
      </label>
      <FieldHelp id={helpId} text={field.description} />
      <FieldError error={error} />
    </div>
  );
}

function SelectField({ field, value, save }: FieldProps) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const helpId = useId();
  // Radix Select refuses an empty item value, and a repeated option would
  // repeat a React key, so the control lists each non-empty option once.
  const options = [...new Set(field.options ?? [])]
    .filter((option) => option !== '')
    .map((option) => ({ value: option, label: option }));

  const choose = async (next: string) => {
    setBusy(true);
    setError(await save(field.id, next));
    setBusy(false);
  };

  return (
    <div {...stylex.props(styles.field)}>
      <span {...stylex.props(styles.label)}>
        {field.label}
      </span>
      <Select
        label={field.label}
        value={typeof value === 'string' ? value : ''}
        options={options}
        disabled={busy}
        onChange={(next) => void choose(next)}
      />
      <FieldHelp id={helpId} text={field.description} />
      <FieldError error={error} />
    </div>
  );
}

function FieldHelp({ id, text }: { id: string; text: string | undefined }) {
  if (text === undefined) return null;
  return (
    <p id={id} {...stylex.props(styles.help)}>
      {text}
    </p>
  );
}

function FieldError({ id, error }: { id?: string; error: string | null }) {
  if (error === null) return null;
  return (
    <p id={id} role="alert" {...stylex.props(styles.error)}>
      {error}
    </p>
  );
}

/** The control for each field type in `describe.schema.json`. */
export function PluginField(props: FieldProps) {
  switch (props.field.type) {
    case 'text':
      return <TextField {...props} numeric={false} />;
    case 'number':
      return <TextField {...props} numeric />;
    case 'boolean':
      return <BooleanField {...props} />;
    case 'select':
      return <SelectField {...props} />;
    default:
      return null;
  }
}
