// The Settings section where you add a plugin by hand, review it and enable or
// disable it (ADR-0047 clauses 1, 5 and 6). Enable exists only on the review
// screen. Every string a plugin or its path can shape, such as the path, name,
// version, contribution titles and error messages, renders only as React text
// children: never in an attribute and never as HTML (ADR-0047 clause 18). The section
// says nothing about what the app restricts, because it restricts nothing a
// plugin does (ADR-0048 clause 5).

import * as stylex from '@stylexjs/stylex';
import { useCallback, useEffect, useId, useState } from 'react';
import type { PluginRecord, PluginReview, PluginsApi } from '../../../shared/types';
import { controlStyles } from '../../components/controlStyles';
import { PluginErrorCard, type FailedPluginRunResult } from '../../plugins/PluginErrorCard';

export const FULL_RIGHTS_WARNING =
  "This plugin runs with your full user rights. Repo Dashboard can't enforce anything it claims.";

/** The review screen shows this whatever the plugin declares (ADR-0048 clause 2). */
export const RUNS_COMMANDS_NOTE = 'It may run commands in your repos, whatever it says below.';

/** Says what the approval hashes cover, as `protocol/SPEC.md` does under "What the approval hashes cover". */
export const HASHES_NOTE =
  'Enable stores a SHA-256 hash of the command file and, for a folder plugin, of dashboard-plugin.json. ' +
  'No other file the plugin loads is hashed. ' +
  'The hashes catch a change to those files between one review and the next, ' +
  'not a file swapped just before a run.';

const CALL_FAILED = 'Could not reach the app. Try again.';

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
  },
  subheading: {
    fontSize: 'var(--font-size-md)',
    fontWeight: 'var(--font-weight-semibold)',
    margin: 0,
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
  path: {
    flexGrow: 1,
    fontFamily: 'var(--font-family-mono)',
    fontSize: 'var(--font-size-md)',
    minWidth: 0,
    overflowWrap: 'anywhere',
  },
  status: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-sm)',
    whiteSpace: 'nowrap',
  },
  panel: {
    backgroundColor: 'var(--color-surface-raised)',
    borderColor: 'var(--color-border)',
    borderRadius: 'var(--radius-md)',
    borderStyle: 'solid',
    borderWidth: 1,
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-4)',
    padding: 'var(--space-5)',
  },
  warning: {
    backgroundColor: 'var(--color-status-warning-bg)',
    borderRadius: 'var(--radius-md)',
    color: 'var(--color-status-warning-fg)',
    fontSize: 'var(--font-size-md)',
    fontWeight: 'var(--font-weight-semibold)',
    margin: 0,
    padding: 'var(--space-4)',
  },
  warningLine: {
    margin: 0,
  },
  facts: {
    columnGap: 'var(--space-5)',
    display: 'grid',
    fontSize: 'var(--font-size-md)',
    gridTemplateColumns: 'max-content 1fr',
    margin: 0,
    rowGap: 'var(--space-2)',
  },
  factRow: {
    display: 'contents',
  },
  term: {
    color: 'var(--color-text-muted)',
  },
  detail: {
    margin: 0,
    overflowWrap: 'anywhere',
  },
  plainList: {
    display: 'flex',
    flexDirection: 'column',
    fontSize: 'var(--font-size-md)',
    gap: 'var(--space-1)',
    margin: 0,
    overflowWrap: 'anywhere',
    paddingInlineStart: 'var(--space-6)',
  },
  actions: {
    display: 'flex',
    gap: 'var(--space-4)',
  },
  button: {
    fontSize: 'var(--font-size-md)',
    paddingBlock: 'var(--space-2)',
    paddingInline: 'var(--space-5)',
  },
  error: {
    color: 'var(--color-status-error-fg)',
    fontSize: 'var(--font-size-md)',
    margin: 0,
    overflowWrap: 'anywhere',
  },
});

const button = [controlStyles.button, controlStyles.focusRing, styles.button] as const;
const primaryButton = [...button, controlStyles.primary] as const;

type ReviewStage = Extract<PluginReview, { stage: 'review' }>;

/** One screen of the add and review flow. Each screen past `list` belongs to one plugin path. */
type Screen =
  | { name: 'list' }
  | { name: 'warning'; path: string }
  | { name: 'review'; review: ReviewStage }
  | { name: 'failed'; path: string; failure: FailedPluginRunResult | { message: string } };

/**
 * A never-approved plugin needs a review before it can run. An approved one
 * that is off shows Disabled, whether the user turned it off or a hash
 * mismatch did: the stored record doesn't say which.
 */
export function pluginStatus(record: PluginRecord): 'Enabled' | 'Disabled' | 'Needs review' {
  if (record.enabled) return 'Enabled';
  return record.approvedHashes === null ? 'Needs review' : 'Disabled';
}

/** Main validated the describe output, but a missing or odd field still shows as blank, never as markup. */
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

function contributionsOf(value: Record<string, unknown>): { kind: string; title: string }[] {
  const list = value.contributions;
  if (!Array.isArray(list)) return [];
  return list.map((entry: unknown) => {
    const fields = typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>) : {};
    return { kind: text(fields.kind), title: text(fields.title) };
  });
}

function capabilityOf(value: Record<string, unknown>, key: string): 'Yes' | 'No' {
  const caps = value.capabilities;
  if (typeof caps !== 'object' || caps === null) return 'No';
  return (caps as Record<string, unknown>)[key] === true ? 'Yes' : 'No';
}

/** Shown on the review screen of a version 1 plugin only (ADR-0057 clause 14). */
export const BACKGROUND_PROCESSES_NOTE =
  "This plugin starts background processes that keep running after the app's call returns.";

/** Maps a version 1 action's `scope` to the words the review screen shows. Any other value shows blank. */
export function actionScopeLabel(scope: unknown): 'One repo' | 'No repo' | '' {
  if (scope === 'repo') return 'One repo';
  if (scope === 'none') return 'No repo';
  return '';
}

function actionsOf(value: Record<string, unknown>): { id: string; label: string; scope: string }[] {
  const list = value.actions;
  if (!Array.isArray(list)) return [];
  return list.map((entry: unknown) => {
    const fields = typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>) : {};
    return { id: text(fields.id), label: text(fields.label), scope: actionScopeLabel(fields.scope) };
  });
}

const CAPABILITIES = [
  { key: 'writesFiles', label: 'Writes files' },
  { key: 'usesNetwork', label: 'Uses the network' },
  { key: 'runsCommandsInRepos', label: 'Runs commands in your repos' },
] as const;

function Failure({ failure }: { failure: FailedPluginRunResult | { message: string } }) {
  if ('kind' in failure) return <PluginErrorCard result={failure} />;
  return (
    <p role="alert" {...stylex.props(styles.error)}>
      {failure.message}
    </p>
  );
}

interface ReviewScreenProps {
  review: ReviewStage;
  busy: boolean;
  onEnable(): void;
  onCancel(): void;
}

function ReviewScreen({ review, busy, onEnable, onCancel }: ReviewScreenProps) {
  const headingId = useId();
  // The review stage with a failed describe goes to the `failed` screen, so this is always a success.
  if (!review.result.ok) return null;
  const value = review.result.value as Record<string, unknown>;
  const contributions = contributionsOf(value);
  // Main validated the describe against the version it declares, so this is the version it was checked as.
  const isVersion1 = value.protocolVersion === 1;
  const actions = isVersion1 ? actionsOf(value) : [];
  return (
    <div role="group" aria-labelledby={headingId} {...stylex.props(styles.panel)}>
      <h3 id={headingId} {...stylex.props(styles.subheading)}>
        Review plugin
      </h3>
      <dl {...stylex.props(styles.facts)}>
        <dt {...stylex.props(styles.term)}>Path</dt>
        <dd data-testid="plugin-review-path" {...stylex.props(styles.detail, styles.path)}>
          {review.path}
        </dd>
        <dt {...stylex.props(styles.term)}>Name</dt>
        <dd data-testid="plugin-review-name" {...stylex.props(styles.detail)}>
          {text(value.name)}
        </dd>
        <dt {...stylex.props(styles.term)}>Version</dt>
        <dd data-testid="plugin-review-version" {...stylex.props(styles.detail)}>
          {text(value.version)}
        </dd>
      </dl>
      <h4 {...stylex.props(styles.subheading)}>Where it appears</h4>
      {contributions.length === 0 ? (
        <p {...stylex.props(styles.help)}>Nothing.</p>
      ) : (
        <ul aria-label="Where it appears" {...stylex.props(styles.plainList)}>
          {contributions.map((contribution, index) => (
            // Contributions from a hostile plugin may repeat, so the key is the position.
            <li key={index}>
              <code>{contribution.kind}</code>: {contribution.title}
            </li>
          ))}
        </ul>
      )}
      <div {...stylex.props(styles.warning)}>
        <p {...stylex.props(styles.warningLine)}>{FULL_RIGHTS_WARNING}</p>
        <p {...stylex.props(styles.warningLine)}>{RUNS_COMMANDS_NOTE}</p>
        {isVersion1 && <p {...stylex.props(styles.warningLine)}>{BACKGROUND_PROCESSES_NOTE}</p>}
      </div>
      {isVersion1 && (
        <>
          <h4 {...stylex.props(styles.subheading)}>Actions</h4>
          {actions.length === 0 ? (
            <p {...stylex.props(styles.help)}>None.</p>
          ) : (
            <ul aria-label="Actions" {...stylex.props(styles.plainList)}>
              {actions.map((action) => (
                // The version 1 schema requires unique action ids, so the id is a stable key.
                <li key={action.id}>
                  <span>{action.label}</span>: <span {...stylex.props(styles.term)}>{action.scope}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <h4 {...stylex.props(styles.subheading)}>What the plugin says it does</h4>
      <dl aria-label="What the plugin says it does" {...stylex.props(styles.facts)}>
        {CAPABILITIES.map(({ key, label }) => (
          <div key={key} {...stylex.props(styles.factRow)}>
            <dt {...stylex.props(styles.term)}>{label}</dt>
            <dd data-testid={`plugin-capability-${key}`} {...stylex.props(styles.detail)}>
              {capabilityOf(value, key)}
            </dd>
          </div>
        ))}
      </dl>
      <p {...stylex.props(styles.help)}>{HASHES_NOTE}</p>
      <div {...stylex.props(styles.actions)}>
        <button type="button" disabled={busy} onClick={onEnable} {...stylex.props(...primaryButton)}>
          Enable
        </button>
        <button type="button" disabled={busy} onClick={onCancel} {...stylex.props(...button)}>
          Cancel
        </button>
      </div>
    </div>
  );
}

export interface PluginsSectionProps {
  api: PluginsApi;
  /** Runs after an enable or disable call returns, whatever its result, once the list is read again. */
  onPluginsChanged?: () => void;
}

export function PluginsSection({ api, onPluginsChanged }: PluginsSectionProps) {
  const [records, setRecords] = useState<PluginRecord[] | null>(null);
  const [screen, setScreen] = useState<Screen>({ name: 'list' });
  const [listError, setListError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pathIdPrefix = useId();
  const warningId = useId();

  const reload = useCallback(async () => {
    try {
      setRecords(await api.list());
      setListError(null);
    } catch (error) {
      console.error('Could not list plugins', error);
      setListError(CALL_FAILED);
    }
  }, [api]);

  useEffect(() => {
    void reload();
  }, [reload]);

  /**
   * Runs one call to main with the buttons disabled. A thrown error shows on
   * the failure screen for `path`, or under the list when `path` is `null`.
   */
  const run = async (path: string | null, call: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setListError(null);
    try {
      await call();
    } catch (error) {
      console.error('Plugin call failed', error);
      if (path === null) setListError(CALL_FAILED);
      else setScreen({ name: 'failed', path, failure: { message: CALL_FAILED } });
    } finally {
      setBusy(false);
    }
  };

  /** Moves to the screen main's `PluginReview` calls for. A failed describe or a refusal ends on the failure screen. */
  const show = (review: PluginReview) => {
    if (review.stage === 'warning') {
      setScreen({ name: 'warning', path: review.path });
    } else if (review.stage === 'refused') {
      setScreen({
        name: 'failed',
        path: review.path,
        failure: { ok: false, kind: review.error, message: review.message, stderr: '' },
      });
    } else if (!review.result.ok) {
      setScreen({ name: 'failed', path: review.path, failure: review.result });
    } else {
      setScreen({ name: 'review', review });
    }
  };

  const add = () =>
    run(null, async () => {
      const picked = await api.pick();
      if ('canceled' in picked) return;
      if (!picked.ok) {
        setListError(picked.message);
        return;
      }
      await reload();
      show(await api.review(picked.plugin.path));
    });

  const openReview = (path: string) => run(path, async () => show(await api.review(path)));

  const confirm = (path: string) => run(path, async () => show(await api.confirmWarning(path)));

  const enable = (review: ReviewStage) =>
    run(review.path, async () => {
      const result = await api.approve(review.path, review.hashes);
      await reload();
      onPluginsChanged?.();
      if (result.ok) setScreen({ name: 'list' });
      else
        setScreen({
          name: 'failed',
          path: review.path,
          failure: { ok: false, kind: result.error, message: result.message, stderr: '' },
        });
    });

  const disable = (path: string) =>
    run(null, async () => {
      const result = await api.disable(path);
      // Reload first, so a successful reload doesn't clear the refusal message.
      await reload();
      onPluginsChanged?.();
      if (!result.ok) setListError(result.message);
    });

  const backToList = () => {
    setScreen({ name: 'list' });
    void reload();
  };

  return (
    <section aria-labelledby="settings-plugins" {...stylex.props(styles.section)}>
      <h2 id="settings-plugins" {...stylex.props(styles.heading)}>
        Plugins
      </h2>

      {screen.name === 'list' && (
        <>
          <p {...stylex.props(styles.help)}>
            A plugin is a program you add here. It stays off until you review it and choose Enable.
          </p>
          {records !== null && records.length === 0 && <p {...stylex.props(styles.help)}>No plugins yet.</p>}
          {records !== null && records.length > 0 && (
            <ul aria-label="Plugins" {...stylex.props(styles.list)}>
              {records.map((record, index) => {
                const pathId = `${pathIdPrefix}-${index}`;
                const status = pluginStatus(record);
                return (
                  <li key={record.path} {...stylex.props(styles.row)}>
                    <span id={pathId} {...stylex.props(styles.path)}>
                      {record.path}
                    </span>
                    <span {...stylex.props(styles.status)}>{status}</span>
                    {record.enabled ? (
                      <button
                        type="button"
                        aria-describedby={pathId}
                        disabled={busy}
                        onClick={() => void disable(record.path)}
                        {...stylex.props(...button)}
                      >
                        Disable
                      </button>
                    ) : (
                      <button
                        type="button"
                        aria-describedby={pathId}
                        disabled={busy}
                        onClick={() => void openReview(record.path)}
                        {...stylex.props(...button)}
                      >
                        Review
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <div {...stylex.props(styles.actions)}>
            <button type="button" disabled={busy} onClick={() => void add()} {...stylex.props(...button)}>
              Add plugin…
            </button>
          </div>
          {listError !== null && (
            <p role="alert" {...stylex.props(styles.error)}>
              {listError}
            </p>
          )}
        </>
      )}

      {screen.name === 'warning' && (
        <div role="group" aria-labelledby={warningId} {...stylex.props(styles.panel)}>
          <h3 id={warningId} {...stylex.props(styles.subheading)}>
            Before this plugin runs
          </h3>
          <p data-testid="plugin-warning-path" {...stylex.props(styles.path)}>
            {screen.path}
          </p>
          <p {...stylex.props(styles.warning)}>{FULL_RIGHTS_WARNING}</p>
          <div {...stylex.props(styles.actions)}>
            <button type="button" disabled={busy} onClick={() => void confirm(screen.path)} {...stylex.props(...button)}>
              Continue
            </button>
            <button type="button" disabled={busy} onClick={backToList} {...stylex.props(...button)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {screen.name === 'review' && (
        <ReviewScreen
          review={screen.review}
          busy={busy}
          onEnable={() => void enable(screen.review)}
          onCancel={backToList}
        />
      )}

      {screen.name === 'failed' && (
        <div {...stylex.props(styles.panel)}>
          <p data-testid="plugin-failed-path" {...stylex.props(styles.path)}>
            {screen.path}
          </p>
          <Failure failure={screen.failure} />
          <p {...stylex.props(styles.help)}>The plugin stays off.</p>
          <div {...stylex.props(styles.actions)}>
            <button type="button" onClick={backToList} {...stylex.props(...button)}>
              Back to plugins
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
