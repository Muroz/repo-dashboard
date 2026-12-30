// The Settings section where you add a plugin by hand, review it, read its
// details and disable or remove it (ADR-0047 clauses 1, 5 and 6). Each stored
// plugin is a row that opens in place below its header, and at most one row is
// open. The list stays on screen whatever the open row shows: its details, the
// full-rights warning, the review with Enable, or an error card. Enable exists
// only in the review. Every string a plugin or its path can shape, such as the
// path, name, version, contribution titles and error messages, renders only as
// React text children: never in an attribute and never as HTML (ADR-0047
// clause 18). The section says nothing about what the app restricts, because
// it restricts nothing a plugin does (ADR-0048 clause 5).

import * as stylex from '@stylexjs/stylex';
import { Fragment, useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { PluginChangeResult, PluginRecord, PluginReview, PluginsApi, PluginSummary } from '../../../shared/types';
import { controlStyles } from '../../components/controlStyles';
import { FULL_RIGHTS_WARNING, PluginDetails } from '../../components/PluginDetails';
import { PluginErrorCard, type FailedPluginRunResult } from '../../plugins/PluginErrorCard';
import { PluginRow } from './PluginRow';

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
  path: {
    fontFamily: 'var(--font-family-mono)',
    fontSize: 'var(--font-size-md)',
    margin: 0,
    minWidth: 0,
    overflowWrap: 'anywhere',
  },
  panel: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-4)',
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
  facts: {
    columnGap: 'var(--space-5)',
    display: 'grid',
    fontSize: 'var(--font-size-md)',
    gridTemplateColumns: 'max-content 1fr',
    margin: 0,
    rowGap: 'var(--space-2)',
  },
  term: {
    color: 'var(--color-text-muted)',
  },
  detail: {
    margin: 0,
    overflowWrap: 'anywhere',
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

/** A refusal from main as an error card, or a call that threw as a plain message. */
type Failure = FailedPluginRunResult | { message: string };

/** What the open row shows below its header. */
type Phase =
  | { name: 'details' }
  | { name: 'loading' }
  | { name: 'warning' }
  | { name: 'review'; review: ReviewStage }
  | { name: 'failed'; failure: Failure };

interface OpenRow {
  path: string;
  phase: Phase;
  /** A refused or failed disable or remove, shown under the details. */
  error: Failure | null;
}

const refusalCard = (error: FailedPluginRunResult['kind'], message: string): FailedPluginRunResult => ({
  ok: false,
  kind: error,
  message,
  stderr: '',
});

/**
 * A row for a plugin main has stored but the list could not be read again
 * for. It follows main's naming: the path's last segment and no version.
 */
function newRow(record: PluginRecord): PluginSummary {
  return {
    path: record.path,
    kind: record.kind,
    enabled: record.enabled,
    status: record.enabled ? 'Enabled' : record.approvedHashes === null ? 'Needs review' : 'Disabled',
    name: record.path.split('/').at(-1) || record.path,
    version: null,
    describe: null,
  };
}

function FailureView({ failure }: { failure: Failure }) {
  if ('kind' in failure) return <PluginErrorCard result={failure} />;
  return (
    <p role="alert" {...stylex.props(styles.error)}>
      {failure.message}
    </p>
  );
}

/** A labelled part of the open row, such as the details or the review. */
function Panel({ title, children }: { title: string; children: ReactNode }) {
  const headingId = useId();
  return (
    <div role="group" aria-labelledby={headingId} {...stylex.props(styles.panel)}>
      <h3 id={headingId} {...stylex.props(styles.subheading)}>
        {title}
      </h3>
      {children}
    </div>
  );
}

export interface PluginsSectionProps {
  api: PluginsApi;
  /** Runs after an enable, disable or remove call returns, whatever its result, once the list is read again. */
  onPluginsChanged?: () => void;
  /** Runs just before an approve call, so card results that arrive before the contributions reload are held. */
  onPluginApproving?: (path: string) => void;
  /** Runs as soon as a disable or remove succeeds, before the list is read again and before `onPluginsChanged`. */
  onPluginDisabled?: (path: string) => void;
}

export function PluginsSection({ api, onPluginsChanged, onPluginApproving, onPluginDisabled }: PluginsSectionProps) {
  const [summaries, setSummaries] = useState<PluginSummary[] | null>(null);
  const [open, setOpen] = useState<OpenRow | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /**
   * Where focus goes once the next render lands, unless the user moved it
   * elsewhere meanwhile: back to `pressed` if it is still in the page, or else
   * to the header of the row at `path`, or Add plugin when `path` is `null` or
   * names no row. A browser drops focus from a button while it is disabled, so
   * focus on the body does not mean the pressed button left the page.
   */
  const [focusRequest, setFocusRequest] = useState<{ path: string | null; pressed: HTMLElement | null } | null>(null);
  const items = useRef(new Map<string, HTMLLIElement>());
  const addButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (focusRequest === null) return;
    setFocusRequest(null);
    const { path, pressed } = focusRequest;
    const active = document.activeElement;
    if (active !== null && active !== document.body && active !== pressed) return;
    if (pressed?.isConnected) {
      pressed.focus();
      return;
    }
    const header = path === null ? null : items.current.get(path)?.querySelector<HTMLButtonElement>(':scope > button');
    (header ?? addButton.current)?.focus();
  }, [focusRequest]);

  /** Reads the list again. Resolves to the new list, or `null` when the read failed. */
  const reload = useCallback(async (): Promise<PluginSummary[] | null> => {
    try {
      const list = await api.summaries();
      setSummaries(list);
      setListError(null);
      // A row whose plugin left the list closes, so a later add of the same path starts closed.
      setOpen((current) => (current !== null && !list.some((summary) => summary.path === current.path) ? null : current));
      return list;
    } catch (error) {
      console.error('Could not list plugins', error);
      setListError(CALL_FAILED);
      return null;
    }
  }, [api]);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Changes the open row only if it is still the row for `path`. */
  const patchRow = (path: string, update: (row: OpenRow) => OpenRow) =>
    setOpen((current) => (current !== null && current.path === path ? update(current) : current));

  const fail = (path: string, failure: Failure) =>
    patchRow(path, () => ({ path, phase: { name: 'failed', failure }, error: null }));

  /**
   * Runs one call to main with the buttons disabled. A call that throws shows
   * its message in the row for `path`: in place of the row's content when
   * `onThrow` is `fail`, under the details when it is `error`. With a `null`
   * path it shows under the list. A new call clears the row's last disable or
   * remove error. Focus then returns to the pressed button. If that button
   * left the page, focus moves to the header of the row `call` returns, or
   * else of the row for `path`, and to Add plugin when that row is gone.
   */
  const run = async (path: string | null, onThrow: 'fail' | 'error', call: () => Promise<{ path: string | null } | void>) => {
    if (busy) return;
    const pressed = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setBusy(true);
    setListError(null);
    if (path !== null) patchRow(path, (row) => ({ ...row, error: null }));
    let focusAfter = { path, pressed };
    try {
      focusAfter = { ...focusAfter, ...(await call()) };
    } catch (error) {
      console.error('Plugin call failed', error);
      const failure = { message: CALL_FAILED };
      if (path === null) setListError(CALL_FAILED);
      else if (onThrow === 'fail') fail(path, failure);
      else patchRow(path, (row) => ({ ...row, error: failure }));
    } finally {
      setBusy(false);
      setFocusRequest(focusAfter);
    }
  };

  /** Shows the stage main's `PluginReview` calls for in the open row. A failed describe or a refusal shows its error card. */
  const show = (review: PluginReview) => {
    const { path } = review;
    if (review.stage === 'warning') patchRow(path, () => ({ path, phase: { name: 'warning' }, error: null }));
    else if (review.stage === 'refused') fail(path, refusalCard(review.error, review.message));
    else if (!review.result.ok) fail(path, review.result);
    else patchRow(path, () => ({ path, phase: { name: 'review', review }, error: null }));
  };

  /** `review` never runs the plugin: an executable comes back at the warning stage (ADR-0047 clause 5). */
  const startReview = (path: string) => run(path, 'fail', async () => show(await api.review(path)));

  const add = () =>
    run(null, 'fail', async () => {
      const picked = await api.pick();
      if ('canceled' in picked) return;
      if (!picked.ok) {
        setListError(picked.message);
        return;
      }
      const { path } = picked.plugin;
      const list = await reload();
      // Main stored the plugin even if the list could not be read again, so its row still shows.
      if (list === null) {
        setSummaries((current) =>
          current?.some((summary) => summary.path === path) ? current : [...(current ?? []), newRow(picked.plugin)],
        );
      }
      setOpen({ path, phase: { name: 'loading' }, error: null });
      try {
        show(await api.review(path));
      } catch (error) {
        console.error('Plugin call failed', error);
        fail(path, { message: CALL_FAILED });
      }
    });

  /** Asks main to run `describe` for an executable. Only the warning's Continue button calls it. */
  const confirm = (path: string) => run(path, 'fail', async () => show(await api.confirmWarning(path)));

  const enable = (review: ReviewStage) => {
    const { path } = review;
    return run(path, 'fail', async () => {
      onPluginApproving?.(path);
      const result = await api.approve(path, review.hashes);
      await reload();
      onPluginsChanged?.();
      if (result.ok) patchRow(path, () => ({ path, phase: { name: 'details' }, error: null }));
      else fail(path, refusalCard(result.error, result.message));
    });
  };

  /**
   * Shows a refused disable or remove in its row. When the plugin has left the
   * list, its row is gone, so the message shows under the list instead.
   */
  const refused = (path: string, result: Extract<PluginChangeResult, { ok: false }>, list: PluginSummary[] | null) => {
    if (list !== null && !list.some((summary) => summary.path === path)) setListError(result.message);
    else patchRow(path, (row) => ({ ...row, error: refusalCard(result.error, result.message) }));
  };

  const disable = (path: string) =>
    run(path, 'error', async () => {
      const result = await api.disable(path);
      // The slots empty at once, even if the contributions reload fails.
      if (result.ok) onPluginDisabled?.(path);
      const list = await reload();
      onPluginsChanged?.();
      if (!result.ok) refused(path, result, list);
    });

  const remove = (path: string) => {
    const index = summaries?.findIndex((summary) => summary.path === path) ?? -1;
    return run(path, 'error', async () => {
      const result = await api.remove(path);
      if (result.ok) onPluginDisabled?.(path);
      const list = await reload();
      onPluginsChanged?.();
      if (!result.ok) {
        refused(path, result, list);
        return;
      }
      setOpen(null);
      // The row that takes the removed row's place gets focus, or Add plugin when none does.
      if (list !== null) return { path: list[index]?.path ?? null };
    });
  };

  const cancel = (path: string) => {
    setOpen(null);
    setFocusRequest({ path, pressed: null });
    void reload();
  };

  const toggle = (summary: PluginSummary, next: boolean) => {
    // While a call is out, the open row stays put, so the call's result lands in the row that made it.
    if (busy) return;
    setListError(null);
    if (!next) {
      setOpen(null);
      return;
    }
    const { path } = summary;
    if (summary.status === 'Needs review') {
      setOpen({ path, phase: { name: 'loading' }, error: null });
      void startReview(path);
    } else {
      setOpen({ path, phase: { name: 'details' }, error: null });
    }
  };

  const body = (summary: PluginSummary, row: OpenRow) => {
    const { phase } = row;
    switch (phase.name) {
      case 'loading':
        return <p {...stylex.props(styles.help)}>Reading the plugin…</p>;
      case 'details':
        return (
          <Panel title="Plugin details">
            <dl {...stylex.props(styles.facts)}>
              <dt {...stylex.props(styles.term)}>Status</dt>
              <dd data-testid="plugin-details-status" {...stylex.props(styles.detail)}>
                {summary.status}
              </dd>
              {summary.describe === null && (
                <>
                  <dt {...stylex.props(styles.term)}>Path</dt>
                  <dd data-testid="plugin-review-path" {...stylex.props(styles.detail, styles.path)}>
                    {summary.path}
                  </dd>
                </>
              )}
            </dl>
            {summary.describe !== null && <PluginDetails path={summary.path} describe={summary.describe} />}
            <div {...stylex.props(styles.actions)}>
              {summary.enabled && summary.describe !== null ? (
                <>
                  <button type="button" disabled={busy} onClick={() => void disable(summary.path)} {...stylex.props(...button)}>
                    Disable
                  </button>
                  <button type="button" disabled={busy} onClick={() => void remove(summary.path)} {...stylex.props(...button)}>
                    Remove
                  </button>
                </>
              ) : (
                <button type="button" disabled={busy} onClick={() => void startReview(summary.path)} {...stylex.props(...button)}>
                  Review
                </button>
              )}
            </div>
            {row.error !== null && <FailureView failure={row.error} />}
          </Panel>
        );
      case 'warning':
        return (
          <Panel title="Before this plugin runs">
            <p data-testid="plugin-warning-path" {...stylex.props(styles.path)}>
              {summary.path}
            </p>
            <p {...stylex.props(styles.warning)}>{FULL_RIGHTS_WARNING}</p>
            <div {...stylex.props(styles.actions)}>
              <button type="button" disabled={busy} onClick={() => void confirm(summary.path)} {...stylex.props(...button)}>
                Continue
              </button>
              <button type="button" disabled={busy} onClick={() => cancel(summary.path)} {...stylex.props(...button)}>
                Cancel
              </button>
            </div>
          </Panel>
        );
      case 'review': {
        const { review } = phase;
        // `show` sends a failed describe to the `failed` phase, so this is always a success.
        if (!review.result.ok) return null;
        return (
          <Panel title="Review plugin">
            <PluginDetails path={review.path} describe={review.result.value} />
            <p {...stylex.props(styles.help)}>{HASHES_NOTE}</p>
            <div {...stylex.props(styles.actions)}>
              <button type="button" disabled={busy} onClick={() => void enable(review)} {...stylex.props(...primaryButton)}>
                Enable
              </button>
              <button type="button" disabled={busy} onClick={() => cancel(review.path)} {...stylex.props(...button)}>
                Cancel
              </button>
            </div>
          </Panel>
        );
      }
      case 'failed':
        return (
          <div {...stylex.props(styles.panel)}>
            <p data-testid="plugin-failed-path" {...stylex.props(styles.path)}>
              {summary.path}
            </p>
            <FailureView failure={phase.failure} />
            <p {...stylex.props(styles.help)}>The plugin stays off.</p>
          </div>
        );
    }
  };

  return (
    <section aria-labelledby="settings-plugins" {...stylex.props(styles.section)}>
      <h2 id="settings-plugins" {...stylex.props(styles.heading)}>
        Plugins
      </h2>
      <p {...stylex.props(styles.help)}>
        A plugin is a program you add here. It stays off until you review it and choose Enable.
      </p>
      {summaries !== null && summaries.length === 0 && <p {...stylex.props(styles.help)}>No plugins yet.</p>}
      {summaries !== null && summaries.length > 0 && (
        <ul aria-label="Plugins" {...stylex.props(styles.list)}>
          {summaries.map((summary) => {
            const row = open !== null && open.path === summary.path ? open : null;
            return (
              <PluginRow
                key={summary.path}
                summary={summary}
                open={row !== null}
                onToggle={(next) => toggle(summary, next)}
                itemRef={(item) => {
                  if (item === null) items.current.delete(summary.path);
                  else items.current.set(summary.path, item);
                }}
              >
                {/* The key mounts each phase fresh. Otherwise React reuses the pressed
                    button's node, so focus left on Continue would sit on Enable. */}
                {row !== null && <Fragment key={row.phase.name}>{body(summary, row)}</Fragment>}
              </PluginRow>
            );
          })}
        </ul>
      )}
      <div {...stylex.props(styles.actions)}>
        <button ref={addButton} type="button" disabled={busy} onClick={() => void add()} {...stylex.props(...button)}>
          Add plugin…
        </button>
      </div>
      {listError !== null && (
        <p role="alert" {...stylex.props(styles.error)}>
          {listError}
        </p>
      )}
    </section>
  );
}
