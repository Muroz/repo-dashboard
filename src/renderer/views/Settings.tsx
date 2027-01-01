// Edits the roots, ignore patterns, skip list, repo groups, Fetch on refresh,
// Allow fast-forward, Show issue and pull request counts, Theme, Plugins and
// each enabled plugin's settings section in `settings.json`. Main checks and saves every change, and this view then shows
// what main saved. Theme and group changes need no scan. The other changes
// apply from the next scan, automatic or Refresh. Adding a root through the
// folder picker starts that scan.

import * as stylex from '@stylexjs/stylex';
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import type { ListEditResult, ScanSettings, SettingsApi, Theme } from '../../shared/types';
import { controlStyles } from '../components/controlStyles';
import { FetchHelpLink } from '../components/FetchHelpLink';
import { GroupsEditor } from '../components/GroupsEditor';
import { PageHeader } from '../components/patterns/PageHeader';
import { SectionHeading } from '../components/patterns/SectionHeading';
import { ThemePicker } from '../components/ThemePicker';
import type { GroupsState } from '../hooks/useGroups';
import { PluginSettingsSections } from './settings/PluginSettingsSections';
import { PluginsSection } from './settings/PluginsSection';

const styles = stylex.create({
  view: {
    color: 'var(--color-text)',
    display: 'flex',
    flexDirection: 'column',
    // The space between sections (ADR-0070 clause 4).
    gap: 'var(--space-section)',
  },
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-4)',
  },
  help: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-md)',
    margin: 0,
  },
  list: {
    backgroundColor: 'var(--color-surface-raised)',
    borderColor: 'var(--color-border)',
    borderRadius: 'var(--radius-md)',
    borderStyle: 'solid',
    borderWidth: 1,
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-2)',
    listStyle: 'none',
    margin: 0,
    paddingBlock: 'var(--space-3)',
    paddingInline: 'var(--space-5)',
  },
  row: {
    alignItems: 'center',
    display: 'flex',
    gap: 'var(--space-4)',
    justifyContent: 'space-between',
    minHeight: 'var(--row-height-md)',
  },
  value: {
    fontFamily: 'var(--font-family-mono)',
    fontSize: 'var(--font-size-md)',
    overflowWrap: 'anywhere',
  },
  empty: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-md)',
    fontStyle: 'italic',
    margin: 0,
  },
  form: {
    alignItems: 'center',
    display: 'flex',
    gap: 'var(--space-4)',
  },
  input: {
    flexGrow: 1,
  },
  button: {
    fontSize: 'var(--font-size-md)',
    paddingBlock: 'var(--space-2)',
    paddingInline: 'var(--space-5)',
  },
  actions: {
    display: 'flex',
    gap: 'var(--space-4)',
  },
  error: {
    color: 'var(--color-status-error-fg)',
    fontSize: 'var(--font-size-md)',
    margin: 0,
  },
});

const button = [controlStyles.button, controlStyles.focusRing, styles.button] as const;
const field = [controlStyles.field, controlStyles.focusRing] as const;

const SAVE_FAILED = 'Could not save the change. Try again.';

function logged(context: string, error: unknown): string {
  console.error(context, error);
  return SAVE_FAILED;
}

interface ValueListProps {
  label: string;
  values: string[];
  emptyText: string;
  onRemove(value: string): void;
}

function ValueList({ label, values, emptyText, onRemove }: ValueListProps) {
  if (values.length === 0) return <p {...stylex.props(styles.empty)}>{emptyText}</p>;
  return (
    <ul aria-label={label} {...stylex.props(styles.list)}>
      {values.map((value) => (
        <li key={value} {...stylex.props(styles.row)}>
          <span {...stylex.props(styles.value)}>{value}</span>
          <button
            type="button"
            aria-label={`Remove ${value}`}
            onClick={() => onRemove(value)}
            {...stylex.props(...button)}
          >
            Remove
          </button>
        </li>
      ))}
    </ul>
  );
}

interface AddFormProps {
  inputLabel: string;
  placeholder: string;
  /** Resolves to the error to show, or `null` once the value is saved. */
  onAdd(value: string): Promise<string | null>;
}

/** A text input and Add button that show main's rejection next to the input. */
function AddForm({ inputLabel, placeholder, onAdd }: AddFormProps) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const errorId = useId();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    const nextError = await onAdd(value);
    setBusy(false);
    setError(nextError);
    if (nextError === null) setValue('');
  };

  return (
    <>
      <form onSubmit={(event) => void submit(event)} {...stylex.props(styles.form)}>
        <input
          type="text"
          aria-label={inputLabel}
          placeholder={placeholder}
          value={value}
          aria-invalid={error !== null}
          aria-describedby={error === null ? undefined : errorId}
          onChange={(event) => {
            setValue(event.target.value);
            setError(null);
          }}
          {...stylex.props(...field, styles.input)}
        />
        <button type="submit" disabled={busy} {...stylex.props(...button)}>
          Add
        </button>
      </form>
      {error !== null && (
        <p id={errorId} role="alert" {...stylex.props(styles.error)}>
          {error}
        </p>
      )}
    </>
  );
}

/** Turns a `ListEditResult` into the list to show and the error for the form. */
async function applyEdit(
  edit: () => Promise<ListEditResult>,
  setList: (list: string[]) => void,
  context: string,
): Promise<string | null> {
  try {
    const result = await edit();
    if (!result.ok) return result.error;
    setList(result.list);
    return null;
  } catch (error) {
    return logged(context, error);
  }
}

export interface SettingsViewProps {
  api: SettingsApi;
  /** The same state the repo list shows, so an edit here updates its sections too. */
  groups: GroupsState;
  /** The view reads the settings again when this changes, for edits made outside it. */
  reloadKey?: number;
  /** Called with the value main saved, so the repo cards can show or hide Update. */
  onAllowFastForwardChange?(on: boolean): void;
  /** Called with the value main saved, so the repo cards can show or hide the count slot. */
  onShowHostCountsChange?(on: boolean): void;
  /** Called after each plugin enable or disable returns, whatever its result, so the plugin slots can follow. */
  onPluginsChanged?(): void;
  /** Called just before a plugin approve call. */
  onPluginApproving?(path: string): void;
  /** Called as soon as a plugin disable or remove succeeds, before `onPluginsChanged`. */
  onPluginDisabled?(path: string): void;
}

interface SettingSwitchProps {
  /** The heading's element id. */
  id: string;
  /** The section heading, also used to name the setting in a save error. */
  title: string;
  /** The checkbox label. It must not repeat `title`, so a screen reader doesn't read the same words twice. */
  label: string;
  help: string;
  on: boolean;
  /** Saves the value and resolves to the one main saved. */
  save(on: boolean): Promise<boolean>;
  onSaved(on: boolean): void;
  /** Shown under the help line whatever the value. */
  children?: ReactNode;
}

/** A switch for one boolean setting. It shows the value main saved. */
function SettingSwitch({ id, title, label, help, on, save, onSaved, children }: SettingSwitchProps) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const helpId = useId();

  const toggle = (next: boolean) => {
    setError(null);
    setBusy(true);
    save(next).then(
      (saved) => {
        setBusy(false);
        onSaved(saved);
      },
      (failure: unknown) => {
        setBusy(false);
        console.error(`Could not save ${title}`, failure);
        setError(`Could not save ${title}. Try again.`);
      },
    );
  };

  return (
    <section aria-labelledby={id} {...stylex.props(styles.section)}>
      <SectionHeading id={id}>{title}</SectionHeading>
      <label {...stylex.props(styles.form)}>
        <input
          type="checkbox"
          role="switch"
          checked={on}
          disabled={busy}
          aria-describedby={helpId}
          onChange={(event) => toggle(event.target.checked)}
          {...stylex.props(controlStyles.checkbox, controlStyles.focusRing)}
        />
        {label}
      </label>
      <p id={helpId} {...stylex.props(styles.help)}>
        {help}
      </p>
      {children}
      {error !== null && (
        <p role="alert" {...stylex.props(styles.error)}>
          {error}
        </p>
      )}
    </section>
  );
}

interface ThemeSettingProps {
  theme: Theme;
  /** Saves the theme and resolves to the one main saved. */
  save(theme: Theme): Promise<Theme>;
  onSaved(theme: Theme): void;
}

/**
 * Picks Light, Dark or System. Main saves the choice and applies it, so this
 * control never touches the page's theme itself (ADR-0017 clause 9).
 */
function ThemeSetting({ theme, save, onSaved }: ThemeSettingProps) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // The radios stay enabled while a save runs so keyboard focus is not lost;
  // a choice made before main answers is dropped, and the picker keeps
  // showing the stored theme until main returns it.
  const choose = (next: Theme) => {
    if (busy) return;
    setError(null);
    setBusy(true);
    save(next).then(
      (saved) => {
        setBusy(false);
        onSaved(saved);
      },
      (failure: unknown) => {
        setBusy(false);
        setError(logged('Could not save Theme', failure));
      },
    );
  };

  return (
    <section aria-labelledby="settings-theme" {...stylex.props(styles.section)}>
      <SectionHeading id="settings-theme">Theme</SectionHeading>
      <ThemePicker value={theme} onChange={choose} />
      {error !== null && (
        <p role="alert" {...stylex.props(styles.error)}>
          {error}
        </p>
      )}
    </section>
  );
}

export function SettingsView({
  api,
  groups,
  reloadKey = 0,
  onAllowFastForwardChange,
  onShowHostCountsChange,
  onPluginsChanged,
  onPluginApproving,
  onPluginDisabled,
}: SettingsViewProps) {
  const [settings, setSettings] = useState<ScanSettings | null>(null);
  const [fetchOnRefresh, setFetchOnRefresh] = useState(false);
  const [allowFastForward, setAllowFastForward] = useState(false);
  const [showHostCounts, setShowHostCounts] = useState(false);
  const [theme, setTheme] = useState<Theme>('system');
  const [loadError, setLoadError] = useState(false);
  const [rootsError, setRootsError] = useState<string | null>(null);
  const [patternsError, setPatternsError] = useState<string | null>(null);
  const [skipError, setSkipError] = useState<string | null>(null);
  // Enabling or disabling a plugin adds or removes its settings section.
  const [pluginChanges, setPluginChanges] = useState(0);

  useEffect(() => {
    let mounted = true;
    Promise.all([
      api.getScanSettings(),
      api.getFetchOnRefresh(),
      api.getAllowFastForward(),
      api.getShowHostCounts(),
      api.getTheme(),
    ]).then(
      ([saved, fetchOn, fastForwardOn, hostCountsOn, savedTheme]) => {
        if (!mounted) return;
        setSettings(saved);
        setFetchOnRefresh(fetchOn);
        setAllowFastForward(fastForwardOn);
        setShowHostCounts(hostCountsOn);
        setTheme(savedTheme);
      },
      (error: unknown) => {
        console.error('Could not read settings', error);
        if (mounted) setLoadError(true);
      },
    );
    return () => {
      mounted = false;
    };
  }, [api, reloadKey]);

  if (loadError || settings === null) {
    return (
      <div {...stylex.props(styles.view)}>
        <PageHeader title="Settings" />
        {loadError ? (
          <p role="alert" {...stylex.props(styles.error)}>
            Could not read settings.
          </p>
        ) : (
          <p {...stylex.props(styles.help)}>Loading settings…</p>
        )}
      </div>
    );
  }

  const setField = (field: keyof ScanSettings) => (list: string[]) =>
    setSettings((current) => (current === null ? current : { ...current, [field]: list }));
  const setRoots = setField('roots');
  const setPatterns = setField('ignorePatterns');
  const setSkipList = setField('skipList');

  /** Runs an edit that resolves to a list, showing a failure in `setError`. */
  const run = (
    edit: () => Promise<string[] | null>,
    setList: (list: string[]) => void,
    setError: (error: string | null) => void,
    context: string,
  ) => {
    setError(null);
    edit().then(
      (list) => {
        // `null` means the user cancelled the folder picker.
        if (list !== null) setList(list);
      },
      (error: unknown) => setError(logged(context, error)),
    );
  };

  return (
    <div {...stylex.props(styles.view)}>
      <PageHeader title="Settings" />
      <p {...stylex.props(styles.help)}>
        Changes apply from the next scan. Adding a root starts a scan; after other changes, use Refresh to scan now.
      </p>

      <section aria-labelledby="settings-roots" {...stylex.props(styles.section)}>
        <SectionHeading id="settings-roots">Roots</SectionHeading>
        <p {...stylex.props(styles.help)}>The folders the app scans for git repos.</p>
        <ValueList
          label="Roots"
          values={settings.roots}
          emptyText="No roots yet."
          onRemove={(root) => run(() => api.removeRoot(root), setRoots, setRootsError, 'Could not remove root')}
        />
        <div {...stylex.props(styles.actions)}>
          <button
            type="button"
            onClick={() => run(() => api.addRootViaPicker(), setRoots, setRootsError, 'Could not add root')}
            {...stylex.props(...button)}
          >
            Add folder…
          </button>
        </div>
        {rootsError !== null && (
          <p role="alert" {...stylex.props(styles.error)}>
            {rootsError}
          </p>
        )}
      </section>

      <section aria-labelledby="settings-patterns" {...stylex.props(styles.section)}>
        <SectionHeading id="settings-patterns">Ignore patterns</SectionHeading>
        <p {...stylex.props(styles.help)}>
          Patterns are matched relative to each root. The scan never enters a matching folder, for example{' '}
          <code>**/archive</code> or <code>clients/*/old</code>.
        </p>
        <ValueList
          label="Ignore patterns"
          values={settings.ignorePatterns}
          emptyText="No ignore patterns."
          onRemove={(pattern) =>
            run(() => api.removeIgnorePattern(pattern), setPatterns, setPatternsError, 'Could not remove pattern')
          }
        />
        <AddForm
          inputLabel="New ignore pattern"
          placeholder="**/archive"
          onAdd={(value) => applyEdit(() => api.addIgnorePattern(value), setPatterns, 'Could not add pattern')}
        />
        {patternsError !== null && (
          <p role="alert" {...stylex.props(styles.error)}>
            {patternsError}
          </p>
        )}
      </section>

      <section aria-labelledby="settings-skip" {...stylex.props(styles.section)}>
        <SectionHeading id="settings-skip">Skip list</SectionHeading>
        <p {...stylex.props(styles.help)}>
          Folder names the scan never enters, at any depth. It always skips <code>.git</code>.
        </p>
        <ValueList
          label="Skip list"
          values={settings.skipList}
          emptyText="The skip list is empty."
          onRemove={(entry) =>
            run(() => api.removeSkipEntry(entry), setSkipList, setSkipError, 'Could not remove skip entry')
          }
        />
        <AddForm
          inputLabel="New skip list entry"
          placeholder="node_modules"
          onAdd={(value) => applyEdit(() => api.addSkipEntry(value), setSkipList, 'Could not add skip entry')}
        />
        <div {...stylex.props(styles.actions)}>
          <button
            type="button"
            onClick={() => run(() => api.resetSkipList(), setSkipList, setSkipError, 'Could not reset skip list')}
            {...stylex.props(...button)}
          >
            Reset to defaults
          </button>
        </div>
        {skipError !== null && (
          <p role="alert" {...stylex.props(styles.error)}>
            {skipError}
          </p>
        )}
      </section>

      <section aria-labelledby="settings-groups" {...stylex.props(styles.section)}>
        <SectionHeading id="settings-groups">Groups</SectionHeading>
        <p {...stylex.props(styles.help)}>
          Each group is a section in the repo list. Deleting a group moves its repos to Ungrouped. Group changes need no
          scan.
        </p>
        <GroupsEditor groups={groups} />
      </section>

      {/* ADR-0008 clause 1. */}
      <SettingSwitch
        id="settings-fetch"
        title="Fetch on refresh"
        label="Fetch every repo on Refresh"
        help="Contacts each repo's remote on every Refresh. Automatic scans fetch too."
        on={fetchOnRefresh}
        save={(on) => api.setFetchOnRefresh(on)}
        onSaved={setFetchOnRefresh}
      >
        {/* ADR-0038 clause 3: the hint opens the help only through FetchHelpLink. */}
        <p {...stylex.props(styles.help)}>
          Fetch uses your own git credentials (SSH key or credential helper) and never prompts for a password or
          passphrase. <FetchHelpLink />
        </p>
      </SettingSwitch>

      {/* ADR-0009 clause 1. */}
      <SettingSwitch
        id="settings-fast-forward"
        title="Allow fast-forward"
        label="Let me fast-forward a branch that is only behind"
        help="Lets you fast-forward a branch that is only behind. This changes files in the repo."
        on={allowFastForward}
        save={(on) => api.setAllowFastForward(on)}
        onSaved={(on) => {
          setAllowFastForward(on);
          onAllowFastForwardChange?.(on);
        }}
      />

      {/* ADR-0043 clause 1. */}
      <SettingSwitch
        id="settings-host-counts"
        title="Show issue and pull request counts"
        label="Show counts on repo cards"
        help="Contacts github.com and gitlab.com for each repo hosted there, using your own git credentials without prompting."
        on={showHostCounts}
        save={(on) => api.setShowHostCounts(on)}
        onSaved={(on) => {
          setShowHostCounts(on);
          onShowHostCountsChange?.(on);
        }}
      />

      <ThemeSetting theme={theme} save={(next) => api.setTheme(next)} onSaved={setTheme} />

      <PluginsSection
        api={api.plugins}
        onPluginsChanged={() => {
          setPluginChanges((count) => count + 1);
          onPluginsChanged?.();
        }}
        {...(onPluginApproving === undefined ? {} : { onPluginApproving })}
        {...(onPluginDisabled === undefined ? {} : { onPluginDisabled })}
      />

      <PluginSettingsSections api={api} reloadKey={`${reloadKey}:${pluginChanges}`} />
    </div>
  );
}
