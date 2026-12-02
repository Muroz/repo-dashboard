import { readFile } from 'node:fs/promises';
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

// Every file type that scripts/build.mts writes to the renderer folder.
const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * Serves one bundle file read from disk, or a 404 when it can't be read.
 * Reading the file directly, not through Electron's `net.fetch`, keeps every
 * network call in one module (ADR-0043 clause 2).
 */
export async function bundleFileResponse(filePath: string): Promise<Response> {
  let body: Buffer;
  try {
    body = await readFile(filePath);
  } catch {
    return new Response('Not found', { status: 404 });
  }
  const type = CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
  return new Response(new Uint8Array(body), { headers: { 'Content-Type': type } });
}

/** The `app:` protocol handler: serves bundle URLs from `rendererDir`. */
export function bundleHandler(rendererDir: string): (request: { url: string }) => Promise<Response> {
  return async (request) => {
    const filePath = resolveBundlePath(request.url, rendererDir);
    return filePath === null ? new Response('Not found', { status: 404 }) : bundleFileResponse(filePath);
  };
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
