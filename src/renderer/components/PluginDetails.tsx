// The body of an open Settings plugin row, for both the details and the review
// screen: the full-rights warning, then the status and facts (path, name,
// version, protocol version), where the plugin appears, its actions and their
// scope, every declared capability, and the row's own buttons (ADR-0047 clause
// 6, ADR-0057 clause 14, ADR-0048 clauses 2 and 5). Both screens draw these
// fields only through this component, so they can't drift apart.
//
// The body is one grid. Every label sits in its first column and every value
// in its second, and each group is a subgrid row of it, so all values start at
// the same x. The claims group's own label spans both columns on a row above
// its claims, whose labels take the first column. Gaps and padding come from
// the ADR-0070 layout tokens, and group labels from the heading ramp. The row's list item is the only box:
// apart from its buttons, no part of the body has a border or background of
// its own, and an error after a failed call shows as a bare error card.
//
// The describe and the path are plugin data and hostile (ADR-0047 clause 18).
// Every string from them renders only as a React text child, never in an
// attribute and never as HTML.

import * as stylex from '@stylexjs/stylex';
import { useId, type ReactNode } from 'react';
import { TriangleAlertIcon } from './icons';

export const FULL_RIGHTS_WARNING =
  "This plugin runs with your full user rights. Repo Dashboard can't enforce anything it claims.";

/** Shown whatever the plugin declares (ADR-0048 clause 2). */
export const RUNS_COMMANDS_NOTE = 'It may run commands in your repos, whatever it says below.';

/** Shown for a version 1 plugin only (ADR-0057 clause 14). */
export const BACKGROUND_PROCESSES_NOTE =
  "This plugin starts background processes that keep running after the app's call returns.";

/** The padding and group gap every open plugin row's body uses, whatever it shows. */
export const rowBodyStyles = stylex.create({
  body: {
    columnGap: 'var(--space-group)',
    display: 'grid',
    fontSize: 'var(--font-size-md)',
    gridTemplateColumns: 'max-content minmax(0, 1fr)',
    padding: 'var(--space-panel)',
    rowGap: 'var(--space-group)',
  },
  /** Turns the body into one column, for a row that shows no facts. */
  stack: {
    display: 'flex',
    flexDirection: 'column',
  },
  /** A group that takes the whole width, such as the warning or the buttons. */
  wide: {
    gridColumn: '1 / -1',
    margin: 0,
    minWidth: 0,
  },
});

const styles = stylex.create({
  warning: {
    alignItems: 'flex-start',
    display: 'flex',
    fontWeight: 'var(--font-weight-regular)',
    gap: 'var(--space-item)',
    overflowWrap: 'anywhere',
  },
  warningIcon: {
    color: 'var(--color-status-warning-fg)',
    display: 'flex',
    flexShrink: 0,
  },
  // A row of the body grid whose two columns line up with every other group's.
  group: {
    display: 'grid',
    gridColumn: '1 / -1',
    gridTemplateColumns: 'subgrid',
    margin: 0,
    rowGap: 'var(--space-item)',
  },
  groupLabel: {
    fontSize: 'var(--font-size-group-label)',
    fontWeight: 'var(--font-weight-group-label)',
    gridColumn: 1,
    margin: 0,
  },
  term: {
    color: 'var(--color-text-muted)',
    gridColumn: 1,
  },
  value: {
    gridColumn: 2,
    margin: 0,
    minWidth: 0,
    overflowWrap: 'anywhere',
  },
  path: {
    fontFamily: 'var(--font-family-mono)',
  },
  muted: {
    color: 'var(--color-text-muted)',
    margin: 0,
  },
  plainList: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-item)',
    margin: 0,
    // Room for the browser's own bullets, which stay as they were (R-200 sets one bullet style later).
    paddingInlineStart: 'var(--space-panel)',
  },
  footer: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-item)',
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

/** The full-rights warning as one paragraph behind a warning icon. Its texts are the app's own. */
export function PluginWarning({ notes }: { notes: readonly string[] }) {
  return (
    <p data-testid="plugin-warning" {...stylex.props(rowBodyStyles.wide, styles.warning)}>
      <span {...stylex.props(styles.warningIcon)}>
        <TriangleAlertIcon />
      </span>
      {notes.join(' ')}
    </p>
  );
}

/** A labelled group: its label in the first column and `children` in the second. */
function Group({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} data-testid="plugin-group" {...stylex.props(styles.group)}>
      <h3 id={id} {...stylex.props(styles.groupLabel)}>
        {label}
      </h3>
      <div {...stylex.props(styles.value)}>{children}</div>
    </div>
  );
}

function Fact({ term, testId, mono = false, children }: { term: string; testId: string; mono?: boolean; children: string }) {
  return (
    <>
      <dt {...stylex.props(styles.term)}>{term}</dt>
      <dd data-testid={testId} {...stylex.props(styles.value, mono && styles.path)}>
        {children}
      </dd>
    </>
  );
}

const CLAIMS_LABEL = 'What the plugin says it does';

/**
 * The declared capabilities. Each claim's label needs the first column, so the
 * group label takes a row of its own above them.
 */
function ClaimsGroup({ describe }: { describe: Record<string, unknown> }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} data-testid="plugin-group" {...stylex.props(styles.group)}>
      <h3 id={id} {...stylex.props(styles.groupLabel, rowBodyStyles.wide)}>
        {CLAIMS_LABEL}
      </h3>
      <dl aria-label={CLAIMS_LABEL} {...stylex.props(styles.group)}>
        {CAPABILITIES.map(({ key, label }) => (
          <Fact key={key} term={label} testId={`plugin-capability-${key}`}>
            {capabilityOf(describe, key)}
          </Fact>
        ))}
      </dl>
    </div>
  );
}

export interface PluginDetailsProps {
  /** The body's accessible name, such as "Plugin details" or "Review plugin". */
  title: string;
  /** The plugin's stored path. */
  path: string;
  /**
   * A describe or manifest main validated. Its fields are read defensively all
   * the same. `null` when main holds none, which shows only the status, the
   * path and `children`, with no warning.
   */
  describe: Record<string, unknown> | null;
  /** The row's status, shown as the first fact when given. */
  status?: string | undefined;
  /** The last group: the row's buttons and any note or error that goes with them. */
  children: ReactNode;
}

export function PluginDetails({ title, path, describe, status, children }: PluginDetailsProps) {
  // Main validated the describe against the version it declares, so this is the version it was checked as.
  const isVersion1 = describe?.protocolVersion === 1;
  const contributions = describe === null ? [] : contributionsOf(describe);
  const actions = describe !== null && isVersion1 ? actionsOf(describe) : [];
  const notes = isVersion1
    ? [FULL_RIGHTS_WARNING, RUNS_COMMANDS_NOTE, BACKGROUND_PROCESSES_NOTE]
    : [FULL_RIGHTS_WARNING, RUNS_COMMANDS_NOTE];
  return (
    <div role="group" aria-label={title} data-testid="plugin-row-body" {...stylex.props(rowBodyStyles.body)}>
      {describe !== null && <PluginWarning notes={notes} />}
      <dl data-testid="plugin-group" {...stylex.props(styles.group)}>
        {status !== undefined && (
          <Fact term="Status" testId="plugin-details-status">
            {status}
          </Fact>
        )}
        <Fact term="Path" testId="plugin-review-path" mono>
          {path}
        </Fact>
        {describe !== null && (
          <>
            <Fact term="Name" testId="plugin-review-name">
              {text(describe.name)}
            </Fact>
            <Fact term="Version" testId="plugin-review-version">
              {text(describe.version)}
            </Fact>
            <Fact term="Protocol version" testId="plugin-review-protocol-version">
              {numberText(describe.protocolVersion)}
            </Fact>
          </>
        )}
      </dl>
      {describe !== null && (
        <>
          <Group label="Where it appears">
            {contributions.length === 0 ? (
              <p {...stylex.props(styles.muted)}>Nothing.</p>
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
          </Group>
          {isVersion1 && (
            <Group label="Actions">
              {actions.length === 0 ? (
                <p {...stylex.props(styles.muted)}>None.</p>
              ) : (
                <ul aria-label="Actions" {...stylex.props(styles.plainList)}>
                  {actions.map((action) => (
                    // The version 1 schema requires unique action ids, so the id is a stable key.
                    <li key={action.id}>
                      <span>{action.label}</span>: <span {...stylex.props(styles.muted)}>{action.scope}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Group>
          )}
          <ClaimsGroup describe={describe} />
        </>
      )}
      <div data-testid="plugin-group" {...stylex.props(rowBodyStyles.wide, styles.footer)}>
        {children}
      </div>
    </div>
  );
}
