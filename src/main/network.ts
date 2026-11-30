// Network lockdown required by ADR-0002: the app makes no network requests.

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

// A structural subset of Electron's Session, so tests can pass a fake.
export interface LockdownSession {
  webRequest: {
    onBeforeRequest(
      listener: (
        details: { url: string },
        callback: (response: { cancel?: boolean }) => void,
      ) => void,
    ): void;
  };
}

/**
 * Cancels every request whose scheme is not local. `onBlocked` sees each
 * cancelled URL; `main.ts` passes the end-to-end test's log there. `onBlocked`
 * only observes; it can't let a cancelled request through.
 */
export function installNetworkLockdown(session: LockdownSession, onBlocked?: (url: string) => void): void {
  session.webRequest.onBeforeRequest((details, callback) => {
    const cancel = !isAllowedUrl(details.url);
    // Answer Electron first, so an `onBlocked` that throws can't hold up the cancel.
    callback({ cancel });
    if (cancel) onBlocked?.(details.url);
  });
}
