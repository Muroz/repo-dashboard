import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  RENDERER_URL,
  bundleHandler,
  installWindowGuards,
  isBundleUrl,
  resolveBundlePath,
  type GuardedWebContents,
} from '../src/main/bundle';

const RENDERER_DIR = path.resolve('/opt/repo-dashboard/dist/renderer');

describe('resolveBundlePath', () => {
  it('maps bundle URLs to files inside the renderer folder', () => {
    expect(resolveBundlePath(RENDERER_URL, RENDERER_DIR)).toBe(
      path.join(RENDERER_DIR, 'index.html'),
    );
    expect(resolveBundlePath('app://bundle/assets/a%20b.js', RENDERER_DIR)).toBe(
      path.join(RENDERER_DIR, 'assets', 'a b.js'),
    );
  });

  // The URL parser folds a literal or `%2e`-encoded `..` segment away, so
  // these resolve to a path that is still inside the renderer folder.
  it.each(['app://bundle/../main/main.js', 'app://bundle/%2e%2e/main/main.js'])(
    'keeps %s inside the renderer folder',
    (url) => {
      const filePath = resolveBundlePath(url, RENDERER_DIR);
      expect(filePath === null || filePath.startsWith(RENDERER_DIR + path.sep)).toBe(true);
    },
  );

  // An encoded slash survives URL parsing and becomes `../` after decoding.
  it.each([
    'app://bundle/..%2Fmain%2Fmain.js',
    'app://bundle/assets/..%2F..%2F..%2Fmain%2Fmain.js',
    'app://bundle/%2E%2E%2F%2E%2E%2Fetc%2Fpasswd',
  ])('returns null for %s', (url) => {
    expect(resolveBundlePath(url, RENDERER_DIR)).toBeNull();
  });

  it('returns null for the folder itself', () => {
    expect(resolveBundlePath('app://bundle/', RENDERER_DIR)).toBeNull();
  });

  it('returns null instead of throwing on malformed percent-encoding', () => {
    expect(() => resolveBundlePath('app://bundle/%E0%A4%A', RENDERER_DIR)).not.toThrow();
    expect(resolveBundlePath('app://bundle/%E0%A4%A', RENDERER_DIR)).toBeNull();
  });

  it('returns null for other hosts and schemes', () => {
    expect(resolveBundlePath('app://other/index.html', RENDERER_DIR)).toBeNull();
    expect(resolveBundlePath('file:///etc/passwd', RENDERER_DIR)).toBeNull();
  });
});

describe('bundleHandler', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-bundle-'));
  const files: Record<string, string> = {
    'index.html': '<!doctype html>',
    'renderer.js': 'run()',
    'renderer.js.map': '{}',
    'renderer.css': 'a{}',
    'assets/fonts/Inter.woff2': 'wOF2',
    'assets/fonts/OFL.txt': 'licence',
    'extra.bin': 'x',
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  mkdirSync(path.join(dir, 'folder'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const handle = bundleHandler(dir);

  it.each([
    ['index.html', 'text/html; charset=utf-8'],
    ['renderer.js', 'text/javascript; charset=utf-8'],
    ['renderer.js.map', 'application/json; charset=utf-8'],
    ['renderer.css', 'text/css; charset=utf-8'],
    ['assets/fonts/Inter.woff2', 'font/woff2'],
    ['assets/fonts/OFL.txt', 'text/plain; charset=utf-8'],
    ['extra.bin', 'application/octet-stream'],
  ])('serves %s from disk as %s', async (file, type) => {
    const response = await handle({ url: `app://bundle/${file}` });
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe(type);
    expect(await response.text()).toBe(files[file]);
  });

  it.each([
    ['a missing file', 'app://bundle/missing.js'],
    ['a folder', 'app://bundle/folder'],
    ['a path that leaves the folder', 'app://bundle/..%2Fescape.js'],
    ['another host', 'app://other/index.html'],
  ])('returns 404 for %s', async (_name, url) => {
    expect((await handle({ url })).status).toBe(404);
  });
});

describe('isBundleUrl', () => {
  it.each([RENDERER_URL, 'app://bundle/settings.html#x'])('accepts %s', (url) => {
    expect(isBundleUrl(url)).toBe(true);
  });

  it.each([
    'file:///Users/x/Downloads/evil.html',
    'devtools://devtools/bundled/inspector.html',
    'https://example.com/',
    'app://other/index.html',
    'app://bundle.example.com/index.html',
    'not a url',
  ])('rejects %s', (url) => {
    expect(isBundleUrl(url)).toBe(false);
  });
});

function fakeWebContents() {
  let openHandler: (() => { action: 'deny' }) | undefined;
  let navigateListener:
    | ((event: { preventDefault(): void }, url: string) => void)
    | undefined;
  const webContents: GuardedWebContents = {
    setWindowOpenHandler(handler) {
      openHandler = handler;
    },
    on(_event, listener) {
      navigateListener = listener;
    },
  };
  function navigate(url: string): { prevented: boolean } {
    if (!navigateListener) throw new Error('no will-navigate listener registered');
    let prevented = false;
    navigateListener({ preventDefault: () => (prevented = true) }, url);
    return { prevented };
  }
  function openWindow(): { action: string } {
    if (!openHandler) throw new Error('no window open handler registered');
    return openHandler();
  }
  return { webContents, navigate, openWindow };
}

describe('the renderer page', () => {
  // ADR-0002 clause 1: even if a note slipped an image past the editor, the
  // page could load it only from the bundle.
  it('sets a Content-Security-Policy that loads no remote content', () => {
    const html = readFileSync(path.resolve('src/renderer/index.html'), 'utf8');
    const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1];
    const directives = new Map(
      (csp ?? '').split(';').map((part) => {
        const [name = '', ...values] = part.trim().split(/\s+/);
        return [name, values] as const;
      }),
    );
    expect(directives.get('default-src')).toEqual(["'self'"]);
    expect(directives.get('img-src')).toEqual(["'self'"]);
    expect(directives.get('connect-src')).toEqual(["'self'"]);
    expect(directives.get('script-src')).toEqual(["'self'"]);
    // ADR-0018 clause 3: a remote font URL fails instead of loading.
    expect(directives.get('font-src')).toEqual(["'self'"]);
  });
});

describe('installWindowGuards', () => {
  it('denies every new window', () => {
    const { webContents, openWindow } = fakeWebContents();
    installWindowGuards(webContents);
    expect(openWindow()).toEqual({ action: 'deny' });
  });

  // A link in a note must never move the window, not even to a bundle page.
  it.each([
    'https://example.com/',
    'http://localhost:3000/',
    'mailto:someone@example.com',
    'file:///Users/x/Downloads/evil.html',
    'devtools://devtools/bundled/inspector.html',
    'app://other/index.html',
    RENDERER_URL,
    'app://bundle/settings.html#x',
  ])('blocks navigation to %s', (url) => {
    const { webContents, navigate } = fakeWebContents();
    installWindowGuards(webContents);
    expect(navigate(url).prevented).toBe(true);
  });
});
