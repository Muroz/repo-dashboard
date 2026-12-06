// Which stored plugin settings values count. Main uses these rules to build
// the Settings sections and the `DASHBOARD_PLUGIN_SETTINGS` variable, so the
// user sees exactly the values the plugin gets.

import type {
  PluginDescribe,
  PluginSettingField,
  PluginSettingValue,
  PluginSettingValues,
} from './types';

/**
 * The fields of a plugin's `settings.section`. A `describe` with no
 * `settings.section` contribution has none, since Settings draws no section
 * for it. `null` stands for no `describe` this session.
 */
export function declaredSettingFields(describe: PluginDescribe | null): PluginSettingField[] {
  if (describe === null) return [];
  if (!describe.contributions.some((contribution) => contribution.kind === 'settings.section')) return [];
  return describe.settingsFields ?? [];
}

/** Whether `value` can be stored for `field`. A number must be finite; a select value must be one of its options. */
export function fitsSettingField(field: PluginSettingField, value: unknown): value is PluginSettingValue {
  switch (field.type) {
    case 'text':
      return typeof value === 'string';
    case 'boolean':
      return typeof value === 'boolean';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'select':
      return typeof value === 'string' && (field.options ?? []).includes(value);
    default:
      return false;
  }
}

/**
 * The stored values of `fields`, leaving out any id `fields` doesn't hold and
 * any value that no longer fits its field, for example after the plugin
 * changed a field's type.
 */
export function declaredSettingValues(
  fields: readonly PluginSettingField[],
  stored: PluginSettingValues | undefined,
): PluginSettingValues {
  if (stored === undefined) return {};
  // `Object.hasOwn` and `Object.fromEntries` keep a field id such as
  // `constructor` from reading or setting a prototype property.
  return Object.fromEntries(
    fields.flatMap((field) => {
      if (!Object.hasOwn(stored, field.id)) return [];
      const value = stored[field.id];
      return fitsSettingField(field, value) ? [[field.id, value]] : [];
    }),
  );
}
