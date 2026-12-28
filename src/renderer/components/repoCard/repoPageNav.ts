// How a card asks App to open its repo's page. App provides the handler; a
// card with no provider opens nothing.

import { createContext, useContext } from 'react';

/**
 * A tab of the repo page: the repo's Jobs, or one plugin `repo.page` named by
 * the plugin's stored path and the page id (ADR-0049 clause 14).
 */
export type RepoPageTab = { kind: 'jobs' } | { kind: 'plugin'; pluginPath: string; pageId: string };

/** Opens the repo page for `realpath`, on `tab`, or on the page's first tab when `tab` is left out. */
export type OpenRepoPage = (realpath: string, tab?: RepoPageTab) => void;

const RepoPageNavContext = createContext<OpenRepoPage | null>(null);

/** Gives every card below it the handler that opens a repo page. */
export const RepoPageNavProvider = RepoPageNavContext.Provider;

/** The handler from the nearest `RepoPageNavProvider`, or `null` with none. */
export const useOpenRepoPage = (): OpenRepoPage | null => useContext(RepoPageNavContext);
