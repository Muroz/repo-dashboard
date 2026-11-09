import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  RENDERER_URL,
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

describe('installWindowGuards', () => {
  it('denies every new window', () => {
    const { webContents, openWindow } = fakeWebContents();
    installWindowGuards(webContents);
    expect(openWindow()).toEqual({ action: 'deny' });
  });

  it.each([
    'https://example.com/',
    'http://localhost:3000/',
    'file:///Users/x/Downloads/evil.html',
    'devtools://devtools/bundled/inspector.html',
    'app://other/index.html',
  ])('blocks navigation to %s', (url) => {
    const { webContents, navigate } = fakeWebContents();
    installWindowGuards(webContents);
    expect(navigate(url).prevented).toBe(true);
  });

  it('allows navigation inside the bundle', () => {
    const { webContents, navigate } = fakeWebContents();
    installWindowGuards(webContents);
    expect(navigate(RENDERER_URL).prevented).toBe(false);
  });
});
