import { describe, expect, it, vi } from 'vitest';
import { GITHUB_API, GITLAB_API } from '../src/main/hosts/hostCounts';
import {
  APP_SCHEME,
  installNetworkLockdown,
  isAllowedUrl,
  type LockdownSession,
  type RequestDetails,
} from '../src/main/network';

const stores = vi.hoisted(() => ({ getSettingsStore: vi.fn() }));
vi.mock('../src/main/persistence/stores', () => stores);
vi.mock('electron', () => ({ net: {} }));

type Listener = Parameters<LockdownSession['webRequest']['onBeforeRequest']>[0];

function fakeSession() {
  const listeners: Listener[] = [];
  const session: LockdownSession = {
    webRequest: {
      onBeforeRequest(listener) {
        listeners.push(listener);
      },
    },
  };
  function request(url: string): { cancel?: boolean } {
    const [listener] = listeners;
    if (!listener) throw new Error('no onBeforeRequest listener registered');
    let response: { cancel?: boolean } | undefined;
    listener({ url }, (r) => {
      response = r;
    });
    if (!response) throw new Error('listener did not call back');
    return response;
  }
  return { session, listeners, request };
}

describe('installNetworkLockdown', () => {
  it('registers exactly one onBeforeRequest listener', () => {
    const { session, listeners } = fakeSession();
    installNetworkLockdown(session);
    expect(listeners).toHaveLength(1);
  });

  it.each([
    'http://example.com/',
    'https://example.com/api',
    'ws://localhost:8080/',
    'wss://example.com/socket',
    'ftp://example.com/file',
    'data:text/plain,hi',
    'blob:https://example.com/uuid',
    'chrome-extension://abc/page.html',
    'not a url',
  ])('cancels %s', (url) => {
    const { session, request } = fakeSession();
    installNetworkLockdown(session);
    expect(request(url)).toEqual({ cancel: true });
  });

  it.each([
    'file:///Applications/Repo%20Dashboard.app/index.html',
    'devtools://devtools/bundled/inspector.html',
    `${APP_SCHEME}://bundle/index.html`,
  ])('allows %s', (url) => {
    const { session, request } = fakeSession();
    installNetworkLockdown(session);
    expect(request(url)).toEqual({ cancel: false });
  });
});

describe('installNetworkLockdown with onBlocked', () => {
  it('reports each cancelled URL and still cancels it', () => {
    const { session, request } = fakeSession();
    const blocked: string[] = [];
    installNetworkLockdown(session, (url) => blocked.push(url));
    expect(request('https://example.com/a')).toEqual({ cancel: true });
    expect(request('not a url')).toEqual({ cancel: true });
    expect(blocked).toEqual(['https://example.com/a', 'not a url']);
  });

  it('cancels the request even when onBlocked throws', () => {
    const { session, listeners } = fakeSession();
    installNetworkLockdown(session, () => {
      throw new Error('log failed');
    });
    const responses: { cancel?: boolean }[] = [];
    expect(() => listeners[0]!({ url: 'https://example.com/' }, (r) => responses.push(r))).toThrow('log failed');
    expect(responses).toEqual([{ cancel: true }]);
  });

  it('does not report an allowed URL', () => {
    const { session, request } = fakeSession();
    const blocked: string[] = [];
    installNetworkLockdown(session, (url) => blocked.push(url));
    expect(request(`${APP_SCHEME}://bundle/index.html`)).toEqual({ cancel: false });
    expect(request('file:///x.html')).toEqual({ cancel: false });
    expect(blocked).toEqual([]);
  });
});

describe('installNetworkLockdown and the host counts setting (ADR-0043)', () => {
  const GITHUB = 'https://api.github.com/search/issues?q=x';
  const GITLAB = 'https://gitlab.com/api/v4/projects/o%2Fr/issues_statistics?scope=all';

  function cancels(details: RequestDetails, showHostCounts: boolean): boolean | undefined {
    stores.getSettingsStore.mockReturnValue({ get: () => ({ showHostCounts }) });
    return cancelsNow(details);
  }
  function cancelsNow(details: RequestDetails): boolean | undefined {
    const { session, listeners } = fakeSession();
    installNetworkLockdown(session);
    const callback = vi.fn<(response: { cancel?: boolean }) => void>();
    listeners[0]!(details, callback);
    expect(callback).toHaveBeenCalledOnce();
    return callback.mock.calls[0]![0].cancel;
  }

  it.each([
    { url: GITHUB, on: false, off: true },
    { url: GITLAB, on: false, off: true },
    { url: 'https://example.com/', on: true, off: true },
  ])('answers $url with cancel $on when the setting is on and $off when it is off', ({ url, on, off }) => {
    expect(cancels({ url }, true)).toBe(on);
    expect(cancels({ url }, false)).toBe(off);
  });

  it.each([
    'https://api.github.com.example.com/search',
    'https://api.github.com@example.com/',
    'http://api.github.com/search/issues',
    'https://github.com/o/r',
    'https://gitlab.com/o/r',
    'https://gitlab.com/api/v4evil',
    'https://example.com/?u=https://api.github.com/',
  ])('cancels %s with the setting on', (url) => {
    expect(cancels({ url }, true)).toBe(true);
  });

  // Electron gives a page's request both fields, and a shared worker's only the origin.
  it.each([
    { name: 'a page', from: { webContentsId: 1, initiatorOrigin: 'app://bundle' } },
    { name: 'web contents with no origin', from: { webContentsId: 1 } },
    { name: 'a shared worker', from: { initiatorOrigin: 'app://bundle' } },
  ])('cancels an API request from $name with the setting on', ({ from }) => {
    expect(cancels({ url: GITHUB, ...from }, true)).toBe(true);
    expect(cancels({ url: GITLAB, ...from }, true)).toBe(true);
  });

  it('reads the setting on each request', () => {
    const { session, request } = fakeSession();
    installNetworkLockdown(session);
    const settings = { showHostCounts: false };
    stores.getSettingsStore.mockReturnValue({ get: () => settings });
    expect(request(GITHUB)).toEqual({ cancel: true });
    settings.showHostCounts = true;
    expect(request(GITHUB)).toEqual({ cancel: false });
    settings.showHostCounts = false;
    expect(request(GITHUB)).toEqual({ cancel: true });
  });

  it('cancels an API request made before the settings load', () => {
    stores.getSettingsStore.mockImplementation(() => {
      throw new Error('Stores not initialised');
    });
    expect(cancelsNow({ url: GITHUB })).toBe(true);
  });

  it('lets through the API bases hostCounts.ts requests', () => {
    expect(cancels({ url: `${GITHUB_API}/x` }, true)).toBe(false);
    expect(cancels({ url: `${GITLAB_API}/x` }, true)).toBe(false);
  });
});

describe('isAllowedUrl', () => {
  it('matches the scheme, not a substring of the URL', () => {
    expect(isAllowedUrl('https://example.com/file:///x')).toBe(false);
    expect(isAllowedUrl(`https://${APP_SCHEME}.example.com/`)).toBe(false);
  });
});
