import path from 'node:path';
import { APP_SCHEME } from './network';

const BUNDLE_HOST = 'bundle';

export const RENDERER_URL = `${APP_SCHEME}://${BUNDLE_HOST}/index.html`;

/** True only for pages inside the app's own bundle. */
export function isBundleUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return parsed.protocol === `${APP_SCHEME}:` && parsed.host === BUNDLE_HOST;
}

/**
 * Maps an `app://bundle/...` URL to a file inside `rendererDir`. Returns null
 * when the URL is malformed or the path would leave `rendererDir`.
 */
export function resolveBundlePath(url: string, rendererDir: string): string | null {
  if (!isBundleUrl(url)) return null;
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(url).pathname);
  } catch {
    return null;
  }
  const root = path.resolve(rendererDir);
  // Decoding can turn `%2F..%2F` into `/../`, so check after resolving.
  const filePath = path.resolve(root, `.${pathname}`);
  return filePath.startsWith(root + path.sep) ? filePath : null;
}

// A structural subset of Electron's WebContents, so tests can pass a fake.
export interface GuardedWebContents {
  setWindowOpenHandler(handler: () => { action: 'deny' }): void;
  on(
    event: 'will-navigate',
    listener: (event: { preventDefault(): void }, url: string) => void,
  ): void;
}

/**
 * Denies every new window and every navigation, even inside the bundle: the
 * app is one page, and a link in a note opens through `notes:openExternal`
 * instead. The network filter still allows `file:` and `devtools:`, so it
 * can't guard navigation.
 */
export function installWindowGuards(webContents: GuardedWebContents): void {
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });
}
