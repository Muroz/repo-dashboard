// Draws the `settings.section` of each enabled plugin with the app's own
// controls, one control per field type in `describe.schema.json`. Main sends
// only the fields the plugin's latest `describe` declares, with their stored
// values, and saves each change in `settings.json` (ADR-0049 clause 12).
//
// Labels, help text, titles and options come from the plugin and are hostile
// (ADR-0049 clause 16). They appear as React text children, and the select
// also puts option labels in `title` and the field label in `aria-label`.
// None of them is ever parsed as markup.

import * as stylex from '@stylexjs/stylex';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type {
  PluginSettingField,
  PluginSettingResult,
  PluginSettingsSection,
  PluginSettingValue,
  SettingsApi,
} from '../../../shared/types';
import { controlStyles } from '../../components/controlStyles';
import { Select } from '../../components/Select';

const styles = stylex.create({
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-4)',
  },
  heading: {
    fontSize: 'var(--font-size-lg)',
    fontWeight: 'var(--font-weight-semibold)',
    lineHeight: 'var(--line-height-tight)',
    margin: 0,
    overflowWrap: 'anywhere',
  },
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

export const PLUGIN_SETTING_ERRORS: Record<Extract<PluginSettingResult, { ok: false }>['error'], string> = {
  STALE: 'The plugin is no longer enabled, or no longer has this setting.',
  'invalid-value': 'The plugin does not accept this value.',
};

const SAVE_FAILED = 'Could not save the change. Try again.';

type Save = (fieldId: string, value: PluginSettingValue) => Promise<string | null>;

interface FieldProps {
  field: PluginSettingField;
  value: PluginSettingValue | undefined;
  save: Save;
}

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
function PluginField(props: FieldProps) {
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

function PluginSection({ section, api }: { section: PluginSettingsSection; api: SettingsApi }) {
  const [values, setValues] = useState(section.values);
  const headingId = useId();

  useEffect(() => setValues(section.values), [section.values]);

  const save: Save = async (fieldId, value) => {
    try {
      const result = await api.setPluginSettingValue(section.pluginPath, fieldId, value);
      if (!result.ok) return PLUGIN_SETTING_ERRORS[result.error];
      setValues((current) => ({ ...current, [fieldId]: result.value }));
      return null;
    } catch (error) {
      console.error('Could not save a plugin setting', error);
      return SAVE_FAILED;
    }
  };

  return (
    <section aria-labelledby={headingId} {...stylex.props(styles.section)}>
      <h2 id={headingId} {...stylex.props(styles.heading)}>
        {section.title}
      </h2>
      {section.fields.map((field) => (
        <PluginField
          key={field.id}
          field={field}
          value={Object.hasOwn(values, field.id) ? values[field.id] : undefined}
          save={save}
        />
      ))}
    </section>
  );
}

export interface PluginSettingsSectionsProps {
  api: SettingsApi;
  /** The component reads the sections again when this changes. */
  reloadKey?: string | number;
}

/** One section per enabled plugin that main lists; nothing when it lists none. */
export function PluginSettingsSections({ api, reloadKey = 0 }: PluginSettingsSectionsProps) {
  const [sections, setSections] = useState<PluginSettingsSection[]>([]);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    let mounted = true;
    api.getPluginSettingsSections().then(
      (next) => {
        if (!mounted) return;
        setSections(next);
        setLoadError(false);
      },
      (error: unknown) => {
        console.error('Could not read plugin settings', error);
        if (mounted) setLoadError(true);
      },
    );
    return () => {
      mounted = false;
    };
  }, [api, reloadKey]);

  if (loadError) {
    return (
      <p role="alert" {...stylex.props(styles.error)}>
        Could not read plugin settings.
      </p>
    );
  }
  return (
    <>
      {sections.map((section) => (
        <PluginSection key={section.pluginPath} section={section} api={api} />
      ))}
    </>
  );
}
