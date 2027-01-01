// A plugin page opened with input from a list row or an action (ADR-0069). It
// is its own in-app history entry, which App keeps, so it shows a breadcrumb
// and no Back control (ADR-0069 clauses 1 and 2).
//
// On mount it asks main for the result `pageInputCache` holds for this input.
// When main has one, the page shows it at once with its age. Then it calls
// `openPage` with the input, because the user opened the page, and shows that
// reply in place of the cached one (ADR-0069 clause 8). With nothing cached it
// shows a placeholder of fixed height until the reply. A `STALE` reply, or any
// other failure, shows `PluginErrorCard` in place of the page. So does a page
// that one of its list rows or actions fails to open: App then leaves the
// breadcrumb and history as they were.
//
// The breadcrumb's earlier parts come from App. Only the last part, the title
// from `pageTitle`, changes when a reply arrives. Every earlier part keeps its
// size, so a new result moves nothing before the title. Under the breadcrumb a
// `PageHeader` shows the same title at the page-title size, as other views do
// (ADR-0071 clause 2). When the title came from the first document's leading
// heading, the document leaves that heading out, so the text shows once.
// Cached and fresh results are hostile plugin output and render only through
// PageHeader, PluginView, PluginActionRow, PluginErrorCard and the
// breadcrumb's text children (ADR-0049 clauses 1 to 3, ADR-0069 clause 10).

import * as stylex from '@stylexjs/stylex';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { PageInput, PageTarget } from '../../shared/pluginViews';
import type {
  PageInputCacheEntry,
  PluginCachedPageRequest,
  PluginCachedPageResult,
  PluginRunResult,
  PluginsApi,
  PluginStatus,
} from '../../shared/types';
import { Breadcrumb, type BreadcrumbPart } from '../components/Breadcrumb';
import { PageHeader } from '../components/patterns/PageHeader';
import { formatRelative } from '../components/repoCard/format';
import { SkeletonRows } from '../components/skeletons/SkeletonRows';
import { parseDocumentBlocks } from './documentBlocks';
import { pageTitle } from './pageTitle';
import { PluginActionRow, type PluginActionHandlers } from './PluginActionRow';
import { PAGE_REQUEST_FAILED } from './PluginActionButton';
import { PluginErrorCard, type FailedPluginRunResult } from './PluginErrorCard';
import { PAGE_UNREACHABLE_MESSAGE } from './PluginNavPage';
import { PluginView } from './PluginView';

type PageResult = PluginRunResult<PluginStatus>;

const unreachable: PageResult = { ok: false, kind: 'SPAWN', message: PAGE_UNREACHABLE_MESSAGE, stderr: '' };

/** How many small rows the placeholder reserves while no result is shown. */
export const INPUT_PAGE_PLACEHOLDER_ROWS = 4;

const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-6)',
    minWidth: 0,
  },
  age: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-sm)',
    margin: 0,
  },
});

/**
 * Whether the first primitive is a document whose first block is a heading
 * with the same text as `title`, once both are trimmed. The heading's text is
 * read the way `pageTitle` reads it, as the raw Markdown after the `#` marker,
 * and a heading with no text to show never matches. The primitives are
 * hostile, so each field gets a runtime type check.
 */
export function leadingHeadingRepeatsTitle(primitives: readonly unknown[], title: string): boolean {
  const first = primitives[0];
  if (typeof first !== 'object' || first === null) return false;
  const { type, markdown } = first as { type?: unknown; markdown?: unknown };
  if (type !== 'document' || typeof markdown !== 'string') return false;
  if (parseDocumentBlocks(markdown)[0]?.type !== 'heading') return false;
  // With no input, `pageTitle` of the document alone is its first heading's text, or ''.
  const heading = pageTitle([first], {}).trim();
  return heading !== '' && heading === title.trim();
}

export interface PluginInputPageProps {
  /** `PluginsApi.openPage`. `repoRealpath` is `undefined` for a `nav.page`. */
  openPage(pluginPath: string, pageId: string, repoRealpath: string | undefined, input: PageInput): Promise<PageResult>;
  /** `PluginsApi.cachedPage`. */
  cachedPage(request: PluginCachedPageRequest): Promise<PluginCachedPageResult>;
  pluginPath: string;
  pageId: string;
  /** The repo the page shows, or `null` for a `nav.page`. */
  repoRealpath: string | null;
  input: PageInput;
  /** The breadcrumb parts before the title, each of which returns to its view. */
  crumbs: readonly BreadcrumbPart[];
  /** What the status's action buttons and list rows call. */
  actionHandlers: PluginActionHandlers;
  /** `PluginsApi.openLink`, for links in document primitives. Without it, such a link opens nothing. */
  openLink?: PluginsApi['openLink'] | undefined;
}

/** What the page shows: a result, and when it came from the cache, the time main stored it. */
interface Shown {
  result: PageResult;
  cachedAt: number | null;
}

interface Load {
  key: string;
  cached: Promise<PageInputCacheEntry | null>;
  fresh: Promise<PageResult>;
}

export function PluginInputPage({
  openPage,
  cachedPage,
  pluginPath,
  pageId,
  repoRealpath,
  input,
  crumbs,
  actionHandlers,
  openLink,
}: PluginInputPageProps) {
  // `null` while neither call has answered, or the cache had nothing.
  const [shown, setShown] = useState<Shown | null>(null);
  // A page that this page's list row or action failed to open. App keeps this
  // page and its history then, and the card shows in place of the result.
  const [openFailure, setOpenFailure] = useState<FailedPluginRunResult | null>(null);
  // StrictMode runs an effect twice on mount, and the ref survives that, so
  // the second run reuses the first calls instead of starting more.
  const load = useRef<Load | null>(null);

  useEffect(() => {
    // NUL can't appear in a path, a page id or JSON text, so different requests never share a key.
    const key = `${pluginPath}\0${pageId}\0${repoRealpath ?? ''}\0${JSON.stringify(input)}`;
    if (load.current?.key !== key) {
      setShown(null);
      setOpenFailure(null);
      const repo = repoRealpath ?? undefined;
      const request: PluginCachedPageRequest = { pluginPath, pageId, input, ...(repo === undefined ? {} : { repoRealpath: repo }) };
      const cached = cachedPage(request).then(
        (reply) => reply.entry,
        () => null,
      );
      // Asked only once the cache answers, so the cached result shows first.
      const fresh = cached.then(() => openPage(pluginPath, pageId, repo, input)).catch(() => unreachable);
      load.current = { key, cached, fresh };
    }
    // Drops a reply that arrives after the page closed or switched requests.
    // `fresh` settles only after `cached`, so the cached entry never replaces the reply.
    let current = true;
    load.current.cached.then((entry) => {
      if (current && entry !== null) setShown({ result: entry.result, cachedAt: entry.cachedAt });
    });
    load.current.fresh.then((result) => current && setShown({ result, cachedAt: null }));
    return () => {
      current = false;
    };
  }, [openPage, cachedPage, pluginPath, pageId, repoRealpath, input]);

  // Records a failed open only while this page still shows the request it was pressed on.
  const failOpen = (key: string | undefined) => (failure: FailedPluginRunResult) => {
    if (load.current?.key === key) setOpenFailure(failure);
  };
  // A STALE reply replaces only the pressed action button, as on any page.
  // Any other failure, which would elsewhere open the target page to show it,
  // shows here instead.
  const handlers: PluginActionHandlers = {
    ...actionHandlers,
    openPage: async (target, targetInput) => {
      const fail = failOpen(load.current?.key);
      const reply = await actionHandlers.openPage(target, targetInput);
      if (reply !== null && !reply.ok && reply.kind !== 'STALE') fail(reply);
      return reply;
    },
  };
  const openRowPage = (target: PageTarget) => {
    const fail = failOpen(load.current?.key);
    actionHandlers.openPage(target.page, target.input).then(
      (reply) => {
        if (reply !== null && !reply.ok) fail(reply);
      },
      () => fail(PAGE_REQUEST_FAILED),
    );
  };

  const result = openFailure ?? shown?.result ?? null;
  const shownPrimitives = shown?.result.ok === true ? shown.result.value.primitives : null;
  const { title, omitHeading } = useMemo(() => {
    const primitives = shownPrimitives ?? [];
    const text = pageTitle(primitives, input);
    return { title: text, omitHeading: leadingHeadingRepeatsTitle(primitives, text) };
  }, [shownPrimitives, input]);

  return (
    <section aria-label={title} {...stylex.props(styles.root)}>
      <Breadcrumb parts={[...crumbs, { label: title }]} />
      <PageHeader title={title} />
      {openFailure === null && shown?.cachedAt != null && (
        <p data-testid="plugin-page-age" title={`Cached at ${new Date(shown.cachedAt).toLocaleString()}`} {...stylex.props(styles.age)}>
          {`Cached ${formatRelative(new Date(shown.cachedAt).toISOString(), new Date())}`}
        </p>
      )}
      {result === null ? (
        <SkeletonRows rows={INPUT_PAGE_PLACEHOLDER_ROWS} label="Loading page" testId="plugin-page-placeholder" />
      ) : result.ok ? (
        <>
          <PluginActionRow
            label="Page actions"
            variant="page"
            pluginPath={pluginPath}
            actions={result.value.actions}
            repo={repoRealpath}
            handlers={handlers}
          />
          <PluginView
            primitives={result.value.primitives}
            onOpenPage={openRowPage}
            runTargets={{ pluginPath, repo: repoRealpath, handlers }}
            // A page opened with input shares its page's folds, whatever the input.
            foldScope={{ pluginPath, viewId: pageId, repoRealpath }}
            openLink={openLink}
            omitLeadingDocumentHeading={omitHeading}
          />
        </>
      ) : (
        <PluginErrorCard result={result} />
      )}
    </section>
  );
}
