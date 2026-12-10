// What a plugin declares, as the Settings review screen and a plugin's
// details both show it: path, name, version, protocol version, where it
// appears, its actions and their scope, every declared capability and the
// full-rights warning (ADR-0047 clause 6, ADR-0057 clause 14, ADR-0048
// clauses 2 and 5). Both screens draw these fields only through this
// component, so they can't drift apart.
//
// The describe and the path are plugin data and hostile (ADR-0047 clause 18).
// Every string from them renders only as a React text child, never in an
// attribute and never as HTML.

import * as stylex from '@stylexjs/stylex';

export const FULL_RIGHTS_WARNING =
  "This plugin runs with your full user rights. Repo Dashboard can't enforce anything it claims.";

/** Shown whatever the plugin declares (ADR-0048 clause 2). */
export const RUNS_COMMANDS_NOTE = 'It may run commands in your repos, whatever it says below.';

/** Shown for a version 1 plugin only (ADR-0057 clause 14). */
export const BACKGROUND_PROCESSES_NOTE =
  "This plugin starts background processes that keep running after the app's call returns.";

const styles = stylex.create({
  details: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-4)',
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
  path: {
    fontFamily: 'var(--font-family-mono)',
    minWidth: 0,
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
});

/** Main validated the describe, but a missing or odd field still shows as blank, never as markup. */
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** A protocol version shows only when it is a number; anything else shows blank. */
const numberText = (value: unknown): string => (typeof value === 'number' ? String(value) : '');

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

/** Maps a version 1 action's `scope` to the words the details show. Any other value shows blank. */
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

export interface PluginDetailsProps {
  /** The plugin's stored path. */
  path: string;
  /** A describe or manifest main validated. Its fields are read defensively all the same. */
  describe: Record<string, unknown>;
}

export function PluginDetails({ path, describe }: PluginDetailsProps) {
  const contributions = contributionsOf(describe);
  // Main validated the describe against the version it declares, so this is the version it was checked as.
  const isVersion1 = describe.protocolVersion === 1;
  const actions = isVersion1 ? actionsOf(describe) : [];
  return (
    <div data-testid="plugin-details" {...stylex.props(styles.details)}>
      <dl {...stylex.props(styles.facts)}>
        <dt {...stylex.props(styles.term)}>Path</dt>
        <dd data-testid="plugin-review-path" {...stylex.props(styles.detail, styles.path)}>
          {path}
        </dd>
        <dt {...stylex.props(styles.term)}>Name</dt>
        <dd data-testid="plugin-review-name" {...stylex.props(styles.detail)}>
          {text(describe.name)}
        </dd>
        <dt {...stylex.props(styles.term)}>Version</dt>
        <dd data-testid="plugin-review-version" {...stylex.props(styles.detail)}>
          {text(describe.version)}
        </dd>
        <dt {...stylex.props(styles.term)}>Protocol version</dt>
        <dd data-testid="plugin-review-protocol-version" {...stylex.props(styles.detail)}>
          {numberText(describe.protocolVersion)}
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
              {capabilityOf(describe, key)}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
