// A plugin's `nav.page`: a `PageHeader` with the page title and a Refresh
// control (ADR-0071 clause 2), and the page's view below it. The page calls
// `openPage` with no repo once when it mounts and once per Refresh click, and
// never on a timer (ADR-0047 clause 13). The title and every value in the
// result came from the plugin, so they render only as React text children,
// through PageHeader, PluginView, PluginActionRow or PluginErrorCard (ADR-0049
// clauses 1 to 3). The title also names the page's region through
// `aria-label`. The status's actions draw as buttons above the primitives
// (ADR-0062 clause 7).

import * as stylex from '@stylexjs/stylex';
import { useEffect, useState } from 'react';
import type { PluginRunResult, PluginsApi, PluginStatus } from '../../shared/types';
import { PageHeader } from '../components/patterns/PageHeader';
import { RefreshButton } from '../components/RefreshButton';
import { PluginActionRow, type PluginActionHandlers } from './PluginActionRow';
import { PluginErrorCard } from './PluginErrorCard';
import { PluginView } from './PluginView';

type PageResult = PluginRunResult<PluginStatus>;

// Fixed text: it doesn't repeat the rejection, which may hold anything.
export const PAGE_UNREACHABLE_MESSAGE = 'The app could not ask main to run this plugin page.';

const unreachable: PageResult = { ok: false, kind: 'SPAWN', message: PAGE_UNREACHABLE_MESSAGE, stderr: '' };

const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-section)',
    minWidth: 0,
  },
  loading: {
    color: 'var(--color-text-muted)',
    margin: 0,
  },
});

export interface PluginNavPageProps {
  /** `PluginsApi.openPage` without a repo, since a `nav.page` takes none. */
  openPage(pluginPath: string, pageId: string): Promise<PageResult>;
  /** The stored path of the plugin that declares the page. */
  pluginPath: string;
  pageId: string;
  /** The page title from the plugin's `describe`, or the page id when the plugin gives no title. */
  title: string;
  /** What the status's action buttons call. Their run targets get no repo. */
  actionHandlers: PluginActionHandlers;
  /** `PluginsApi.openLink`, for links in document primitives. Without it, such a link opens nothing. */
  openLink?: PluginsApi['openLink'] | undefined;
}

export function PluginNavPage({ openPage, pluginPath, pageId, title, actionHandlers, openLink }: PluginNavPageProps) {
  const [refreshes, setRefreshes] = useState(0);
  // `null` while a call runs. A Refresh clears the last result, so the page
  // never shows an old result as if it were new.
  const [result, setResult] = useState<PageResult | null>(null);

  useEffect(() => {
    // Drops an answer that arrives after the page closed or switched plugins.
    let current = true;
    setResult(null);
    openPage(pluginPath, pageId).then(
      (answer) => current && setResult(answer),
      () => current && setResult(unreachable),
    );
    return () => {
      current = false;
    };
  }, [openPage, pluginPath, pageId, refreshes]);

  return (
    // `aria-label` is a plain attribute, so React sets the hostile title as text.
    <section aria-label={title} {...stylex.props(styles.root)}>
      <PageHeader
        title={title}
        actions={
          <div role="toolbar" aria-label="Plugin page">
            <RefreshButton
              scanning={result === null}
              busyLabel="Loading"
              onRefresh={() => setRefreshes((count) => count + 1)}
            />
          </div>
        }
      />
      {result === null ? (
        <p role="status" {...stylex.props(styles.loading)}>
          Loading…
        </p>
      ) : result.ok ? (
        <PluginView
          primitives={result.value.primitives}
          onOpenPage={(target) => void actionHandlers.openPage(target.page, target.input)}
          runTargets={{ pluginPath, repo: null, handlers: actionHandlers }}
          foldScope={{ pluginPath, viewId: pageId, repoRealpath: null }}
          openLink={openLink}
          actions={
            <PluginActionRow
              label="Page actions"
              variant="page"
              pluginPath={pluginPath}
              actions={result.value.actions}
              repo={null}
              handlers={actionHandlers}
            />
          }
        />
      ) : (
        <PluginErrorCard result={result} />
      )}
    </section>
  );
}
