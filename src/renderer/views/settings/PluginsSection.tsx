// The Settings section where you add a plugin by hand, review it, open its
// details and disable or remove it (ADR-0047 clauses 1, 5 and 6). Enable
// exists only on the review screen. Each list row names the plugin from the
// summary main builds, and opens the plugin's details. Every string a plugin
// or its path can shape, such as the path, name, version, contribution titles
// and error messages, renders only as React text children: never in an
// attribute and never as HTML (ADR-0047 clause 18). The section says nothing
// about what the app restricts, because it restricts nothing a plugin does
// (ADR-0048 clause 5).

import * as stylex from '@stylexjs/stylex';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { PluginReview, PluginsApi, PluginSummary } from '../../../shared/types';
import { controlStyles } from '../../components/controlStyles';
import { FULL_RIGHTS_WARNING, PluginDetails } from '../../components/PluginDetails';
import { PluginErrorCard, type FailedPluginRunResult } from '../../plugins/PluginErrorCard';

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
  rowButton: {
    alignItems: 'center',
    display: 'flex',
    fontSize: 'var(--font-size-md)',
    gap: 'var(--space-4)',
    minHeight: 'var(--row-height-md)',
    paddingBlock: 'var(--space-2)',
    paddingInline: 'var(--space-4)',
    textAlign: 'start',
    width: '100%',
  },
  name: {
    flexGrow: 1,
    minWidth: 0,
    overflowWrap: 'anywhere',
  },
  version: {
    color: 'var(--color-text-muted)',
    fontFamily: 'var(--font-family-mono)',
    fontSize: 'var(--font-size-sm)',
    overflowWrap: 'anywhere',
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

/** One screen of the section. Each screen past `list` belongs to one plugin path. */
type Screen =
  | { name: 'list' }
  | { name: 'details'; path: string }
  | { name: 'warning'; path: string }
  | { name: 'review'; review: ReviewStage }
  | { name: 'failed'; path: string; failure: FailedPluginRunResult | { message: string } };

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
  return (
    <div role="group" aria-labelledby={headingId} {...stylex.props(styles.panel)}>
      <h3 id={headingId} {...stylex.props(styles.subheading)}>
        Review plugin
      </h3>
      <PluginDetails path={review.path} describe={review.result.value} />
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
  /** Runs after an enable, disable or remove call returns, whatever its result, once the list is read again. */
  onPluginsChanged?: () => void;
  /** Runs just before an approve call, so card results that arrive before the contributions reload are held. */
  onPluginApproving?: (path: string) => void;
  /** Runs as soon as a disable or remove succeeds, before the list is read again and before `onPluginsChanged`. */
  onPluginDisabled?: (path: string) => void;
}

export function PluginsSection({ api, onPluginsChanged, onPluginApproving, onPluginDisabled }: PluginsSectionProps) {
  const [summaries, setSummaries] = useState<PluginSummary[] | null>(null);
  const [screen, setScreen] = useState<Screen>({ name: 'list' });
  const [listError, setListError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const warningId = useId();
  const detailsId = useId();
  const rowButtons = useRef(new Map<string, HTMLButtonElement>());
  const detailsHeading = useRef<HTMLHeadingElement>(null);
  // The row whose button takes focus when Back returns to the list.
  const [focusRow, setFocusRow] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setSummaries(await api.summaries());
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
      onPluginApproving?.(review.path);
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
      // The slots empty at once, even if the contributions reload fails.
      if (result.ok) onPluginDisabled?.(path);
      // Reload first, so a successful reload doesn't clear the refusal message.
      await reload();
      onPluginsChanged?.();
      if (!result.ok) setListError(result.message);
    });

  const remove = (path: string) =>
    run(null, async () => {
      const result = await api.remove(path);
      if (result.ok) onPluginDisabled?.(path);
      await reload();
      onPluginsChanged?.();
      if (result.ok) setScreen({ name: 'list' });
      else setListError(result.message);
    });

  const backToList = () => {
    setScreen({ name: 'list' });
    void reload();
  };

  const openDetails = (path: string) => {
    setListError(null);
    setScreen({ name: 'details', path });
  };

  const closeDetails = (path: string) => {
    setListError(null);
    setScreen({ name: 'list' });
    setFocusRow(path);
  };

  // A details screen whose plugin left the list, after a remove or a reload,
  // shows the list instead.
  const details = screen.name === 'details' ? summaries?.find((summary) => summary.path === screen.path) : undefined;
  const showList = screen.name === 'list' || (screen.name === 'details' && details === undefined);

  // Opening the details moves focus to their heading, so a keyboard user
  // starts there and not on a button the list took away.
  const detailsPath = details?.path;
  useEffect(() => {
    if (detailsPath !== undefined) detailsHeading.current?.focus();
  }, [detailsPath]);

  useEffect(() => {
    if (!showList || focusRow === null) return;
    rowButtons.current.get(focusRow)?.focus();
    setFocusRow(null);
  }, [showList, focusRow]);

  return (
    <section aria-labelledby="settings-plugins" {...stylex.props(styles.section)}>
      <h2 id="settings-plugins" {...stylex.props(styles.heading)}>
        Plugins
      </h2>

      {showList && (
        <>
          <p {...stylex.props(styles.help)}>
            A plugin is a program you add here. It stays off until you review it and choose Enable.
          </p>
          {summaries !== null && summaries.length === 0 && <p {...stylex.props(styles.help)}>No plugins yet.</p>}
          {summaries !== null && summaries.length > 0 && (
            <ul aria-label="Plugins" {...stylex.props(styles.list)}>
              {summaries.map((summary) => (
                <li key={summary.path}>
                  {/* The text children give the button its name: name, version, then status. */}
                  <button
                    type="button"
                    ref={(element) => {
                      if (element === null) rowButtons.current.delete(summary.path);
                      else rowButtons.current.set(summary.path, element);
                    }}
                    onClick={() => openDetails(summary.path)}
                    {...stylex.props(controlStyles.button, controlStyles.focusRing, styles.rowButton)}
                  >
                    <span {...stylex.props(styles.name)}>{summary.name}</span>
                    {summary.version !== null && (
                      <>
                        {' '}
                        <span {...stylex.props(styles.version)}>{summary.version}</span>
                      </>
                    )}{' '}
                    <span {...stylex.props(styles.status)}>{summary.status}</span>
                  </button>
                </li>
              ))}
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

      {details !== undefined && (
        <div role="group" aria-labelledby={detailsId} {...stylex.props(styles.panel)}>
          <h3 id={detailsId} ref={detailsHeading} tabIndex={-1} {...stylex.props(styles.subheading)}>
            Plugin details
          </h3>
          <dl {...stylex.props(styles.facts)}>
            <dt {...stylex.props(styles.term)}>Status</dt>
            <dd data-testid="plugin-details-status" {...stylex.props(styles.detail)}>
              {details.status}
            </dd>
            {details.describe === null && (
              <>
                <dt {...stylex.props(styles.term)}>Path</dt>
                <dd data-testid="plugin-review-path" {...stylex.props(styles.detail, styles.path)}>
                  {details.path}
                </dd>
              </>
            )}
          </dl>
          {details.describe !== null && <PluginDetails path={details.path} describe={details.describe} />}
          <div {...stylex.props(styles.actions)}>
            {details.enabled && details.describe !== null ? (
              <>
                <button type="button" disabled={busy} onClick={() => void disable(details.path)} {...stylex.props(...button)}>
                  Disable
                </button>
                <button type="button" disabled={busy} onClick={() => void remove(details.path)} {...stylex.props(...button)}>
                  Remove
                </button>
              </>
            ) : (
              <button type="button" disabled={busy} onClick={() => void openReview(details.path)} {...stylex.props(...button)}>
                Review
              </button>
            )}
            <button type="button" disabled={busy} onClick={() => closeDetails(details.path)} {...stylex.props(...button)}>
              Back
            </button>
          </div>
          {listError !== null && (
            <p role="alert" {...stylex.props(styles.error)}>
              {listError}
            </p>
          )}
        </div>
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
