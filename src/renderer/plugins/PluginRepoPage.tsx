// A plugin's `repo.page` for one repo, which the repo page shows as one of its
// tabs. Its breadcrumb is the repo page's, so it has no Back control
// (ADR-0064 clause 6). It calls `openPage` once per plugin path, page id and repo realpath,
// when the user opens the page, and never on a re-render or a timer (ADR-0047
// clause 13). Main checks all three ids again and answers `STALE` when one no
// longer matches (ADR-0049 clause 14). The repo page's `PageHeader` already
// shows the repo name and the tab names the page, so the panel draws no
// heading, title or repo name of its own (ADR-0071 clause 3). The title only
// names the panel's region, through `aria-label`. Every value in the result
// came from the plugin, so it renders only as React text children, through
// PluginView, PluginActionRow or PluginErrorCard (ADR-0049 clauses 1 to 3).
// The status's actions draw as buttons above the primitives (ADR-0062 clause 7).

import * as stylex from '@stylexjs/stylex';
import { useEffect, useRef, useState } from 'react';
import type { PluginRunResult, PluginsApi, PluginStatus } from '../../shared/types';
import { PluginActionRow, type PluginActionHandlers } from './PluginActionRow';
import { PluginErrorCard } from './PluginErrorCard';
import { PAGE_UNREACHABLE_MESSAGE } from './PluginNavPage';
import { PluginView } from './PluginView';

type PageResult = PluginRunResult<PluginStatus>;

const unreachable: PageResult = { ok: false, kind: 'SPAWN', message: PAGE_UNREACHABLE_MESSAGE, stderr: '' };

const styles = stylex.create({
  // The action row sits one section gap above the first primitive, as the
  // primitives sit inside `PluginView` (ADR-0070 clause 4).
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

export interface PluginRepoPageProps {
  /** `PluginsApi.openPage` with a repo realpath, which a `repo.page` needs. */
  openPage(pluginPath: string, pageId: string, repoRealpath: string): Promise<PageResult>;
  /** The stored path of the plugin that declares the page. */
  pluginPath: string;
  pageId: string;
  repoRealpath: string;
  /**
   * The page title from the plugin's `describe`, or the page id when the
   * plugin gives no title or no such page. It names the panel's region and is
   * never drawn as text.
   */
  title: string;
  /** What the status's action buttons call. Their run targets get this page's repo. */
  actionHandlers: PluginActionHandlers;
  /** `PluginsApi.openLink`, for links in document primitives. Without it, such a link opens nothing. */
  openLink?: PluginsApi['openLink'] | undefined;
}

interface Call {
  key: string;
  answer: Promise<PageResult>;
}

export function PluginRepoPage({
  openPage,
  pluginPath,
  pageId,
  repoRealpath,
  title,
  actionHandlers,
  openLink,
}: PluginRepoPageProps) {
  // `null` while the call runs.
  const [result, setResult] = useState<PageResult | null>(null);
  // StrictMode runs an effect twice on mount, and the ref survives that, so
  // the second run reuses the first call instead of starting another.
  const call = useRef<Call | null>(null);

  useEffect(() => {
    // NUL can't appear in a path or a page id, so different ids never share a key.
    const key = `${pluginPath}\0${pageId}\0${repoRealpath}`;
    if (call.current?.key !== key) {
      setResult(null);
      call.current = { key, answer: openPage(pluginPath, pageId, repoRealpath).catch(() => unreachable) };
    }
    // Drops an answer that arrives after the page closed or switched ids.
    let current = true;
    call.current.answer.then((answer) => current && setResult(answer));
    return () => {
      current = false;
    };
  }, [openPage, pluginPath, pageId, repoRealpath]);

  return (
    // `aria-label` is a plain attribute, so React sets the hostile title as text.
    <section aria-label={title} {...stylex.props(styles.root)}>
      {result === null ? (
        <p role="status" {...stylex.props(styles.loading)}>
          Loading…
        </p>
      ) : result.ok ? (
        <>
          <PluginActionRow
            label="Page actions"
            variant="page"
            pluginPath={pluginPath}
            actions={result.value.actions}
            repo={repoRealpath}
            handlers={actionHandlers}
          />
          <PluginView
            primitives={result.value.primitives}
            onOpenPage={(target) => void actionHandlers.openPage(target.page, target.input)}
            runTargets={{ pluginPath, repo: repoRealpath, handlers: actionHandlers }}
            foldScope={{ pluginPath, viewId: pageId, repoRealpath }}
            openLink={openLink}
          />
        </>
      ) : (
        <PluginErrorCard result={result} />
      )}
    </section>
  );
}
