// Wires the channels that open a page in the user's default browser. The app
// itself sends no request (ADR-0002 clause 2); the user's own app does, after
// the user clicks.
//
// - `notes:openExternal` opens a link from a note in the browser or mail app.
// - `repo:openWebPage` and `repo:openHostList` open a scanned repo's page or
//   its issue or pull request list. The renderer names the repo by realpath
//   only, and main rebuilds the URL from the remote of its own latest scan
//   (ADR-0042 clauses 5 to 7, ADR-0043 clause 9).

import { shell } from 'electron';
import { allowedExternalUrl } from '../../shared/externalUrl';
import { IPC_CHANNELS, type HostListKind, type OpenLinkResult, type OpenRepoPageResult } from '../../shared/types';
import { httpsOnly, toHostListUrl, toWebPageUrl } from '../git/remoteUrl';
import type { ScannedRepos } from '../scannedRepos';

type IpcMainLike = { handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): unknown };

const defaultOpenExternal = (url: string): Promise<void> => shell.openExternal(url);

export interface OpenExternalIpcDeps {
  ipcMain: IpcMainLike;
  openExternal?: (url: string) => Promise<void>;
}

export function registerOpenExternalIpc(deps: OpenExternalIpcDeps): void {
  const openExternal = deps.openExternal ?? defaultOpenExternal;
  deps.ipcMain.handle(IPC_CHANNELS.notesOpenExternal, async (_event, href): Promise<OpenLinkResult> => {
    // The renderer checked already, but a compromised renderer could send a
    // `file:` URL or a custom scheme that starts another app.
    const url = allowedExternalUrl(href);
    if (url === null) return { ok: false, code: 'REFUSED' };
    try {
      await openExternal(url);
      return { ok: true };
    } catch {
      return { ok: false, code: 'FAILED' };
    }
  });
}

export interface RepoPageIpcDeps {
  ipcMain: IpcMainLike;
  scannedRepos: Pick<ScannedRepos, 'getLatestRemote'>;
  openExternal?: (url: string) => Promise<void>;
  /** Tests swap these to check the https gate. */
  buildWebPageUrl?: (remote: string) => string | null;
  buildHostListUrl?: (remote: string, kind: HostListKind) => string | null;
}

const STALE: OpenRepoPageResult = { ok: false, error: 'STALE' };

/** Reads an own property of an IPC argument, which a compromised renderer may shape freely. */
function field(request: unknown, key: string): unknown {
  return typeof request === 'object' && request !== null && Object.hasOwn(request, key)
    ? (request as Record<string, unknown>)[key]
    : undefined;
}

export function registerRepoPageIpc(deps: RepoPageIpcDeps): void {
  const openExternal = deps.openExternal ?? defaultOpenExternal;
  const buildWebPageUrl = deps.buildWebPageUrl ?? toWebPageUrl;
  const buildHostListUrl = deps.buildHostListUrl ?? toHostListUrl;

  // The remote is hostile repo input, so it reaches the browser only through
  // a remoteUrl.ts builder and then the https check (ADR-0042 clause 7).
  const open = async (request: unknown, build: (remote: string) => string | null): Promise<OpenRepoPageResult> => {
    const remote = deps.scannedRepos.getLatestRemote(field(request, 'realpath'));
    if (typeof remote !== 'string') return STALE;
    const built = build(remote);
    const url = built === null ? null : httpsOnly(built);
    if (url === null) return STALE;
    try {
      await openExternal(url);
      return { ok: true };
    } catch {
      // The result type allows only STALE as a failure code.
      return STALE;
    }
  };

  deps.ipcMain.handle(IPC_CHANNELS.repoOpenWebPage, (_event, request) => open(request, buildWebPageUrl));
  deps.ipcMain.handle(IPC_CHANNELS.repoOpenHostList, (_event, request) => {
    const kind = field(request, 'kind');
    if (kind !== 'issues' && kind !== 'pulls') return Promise.resolve(STALE);
    return open(request, (remote) => buildHostListUrl(remote, kind));
  });
}
