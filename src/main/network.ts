// Network lockdown required by ADR-0002: blocks the app's own network requests.
// The one exception is ADR-0043: while the user has `showHostCounts` on, the
// main process may call the GitHub and GitLab APIs. Fetch on refresh (ADR-0008)
// runs in a `git` child process, which this filter doesn't see.

import { getSettingsStore } from './persistence/stores';

/** Scheme that serves the renderer bundle from disk. */
export const APP_SCHEME = 'app';

const ALLOWED_PROTOCOLS = new Set(['file:', 'devtools:', `${APP_SCHEME}:`]);

export function isAllowedUrl(url: string): boolean {
  let protocol: string;
  try {
    protocol = new URL(url).protocol;
  } catch {
    return false;
  }
  return ALLOWED_PROTOCOLS.has(protocol);
}

// The trailing slashes keep out lookalike hosts such as `api.github.com.evil.test`.
const HOST_COUNTS_PREFIXES = ['https://api.github.com/', 'https://gitlab.com/api/v4/'];

/** The parts of Electron's request details the lockdown reads. */
export interface RequestDetails {
  url: string;
  webContentsId?: number;
  initiatorOrigin?: string;
}

// Electron leaves both fields out for a request the main process starts. A
// shared worker's request has no `webContentsId` either, only an origin.
function isFromMainProcess(details: RequestDetails): boolean {
  return details.webContentsId === undefined && details.initiatorOrigin === undefined;
}

function showHostCounts(): boolean {
  try {
    return getSettingsStore().get().showHostCounts === true;
  } catch {
    // The stores load after the lockdown is installed.
    return false;
  }
}

function isHostCountsRequest(details: RequestDetails): boolean {
  return (
    HOST_COUNTS_PREFIXES.some((prefix) => details.url.startsWith(prefix)) &&
    isFromMainProcess(details) &&
    showHostCounts()
  );
}

// A structural subset of Electron's Session, so tests can pass a fake.
export interface LockdownSession {
  webRequest: {
    onBeforeRequest(
      listener: (
        details: RequestDetails,
        callback: (response: { cancel?: boolean }) => void,
      ) => void,
    ): void;
  };
}

/**
 * Cancels every request whose scheme is not local, except a counts request
 * ADR-0043 allows. `onBlocked` sees each cancelled URL; `main.ts` passes the
 * end-to-end test's log there. `onBlocked` only observes; it can't let a
 * cancelled request through.
 */
export function installNetworkLockdown(session: LockdownSession, onBlocked?: (url: string) => void): void {
  session.webRequest.onBeforeRequest((details, callback) => {
    const cancel = !isAllowedUrl(details.url) && !isHostCountsRequest(details);
    // Answer Electron first, so an `onBlocked` that throws can't hold up the cancel.
    callback({ cancel });
    if (cancel) onBlocked?.(details.url);
  });
}
