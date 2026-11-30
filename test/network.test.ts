import { describe, expect, it } from 'vitest';
import {
  APP_SCHEME,
  installNetworkLockdown,
  isAllowedUrl,
  type LockdownSession,
} from '../src/main/network';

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

describe('isAllowedUrl', () => {
  it('matches the scheme, not a substring of the URL', () => {
    expect(isAllowedUrl('https://example.com/file:///x')).toBe(false);
    expect(isAllowedUrl(`https://${APP_SCHEME}.example.com/`)).toBe(false);
  });
});
