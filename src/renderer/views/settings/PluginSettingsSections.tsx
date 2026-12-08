// Draws the `settings.section` of each enabled plugin with the app's own
// controls from `src/renderer/plugins/PluginFields.tsx`. Main sends only the
// fields the plugin's latest `describe` declares, with their stored values,
// and saves each change in `settings.json` (ADR-0049 clause 12).
//
// Titles come from the plugin and are hostile (ADR-0049 clause 16). They
// appear only as React text children.

import * as stylex from '@stylexjs/stylex';
import { useEffect, useId, useState } from 'react';
import type { PluginSettingResult, PluginSettingsSection, SettingsApi } from '../../../shared/types';
import { PluginField, type SaveField } from '../../plugins/PluginFields';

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
  error: {
    color: 'var(--color-status-error-fg)',
    fontSize: 'var(--font-size-md)',
    margin: 0,
  },
});

export const PLUGIN_SETTING_ERRORS: Record<Extract<PluginSettingResult, { ok: false }>['error'], string> = {
  STALE: 'The plugin is no longer enabled, or no longer has this setting.',
  'invalid-value': 'The plugin does not accept this value.',
};

const SAVE_FAILED = 'Could not save the change. Try again.';

function PluginSection({ section, api }: { section: PluginSettingsSection; api: SettingsApi }) {
  const [values, setValues] = useState(section.values);
  const headingId = useId();

  useEffect(() => setValues(section.values), [section.values]);

  const save: SaveField = async (fieldId, value) => {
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
