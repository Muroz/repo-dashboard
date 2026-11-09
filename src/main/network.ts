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

export function installNetworkLockdown(session: LockdownSession): void {
  session.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !isAllowedUrl(details.url) });
  });
}
