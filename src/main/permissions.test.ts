import { describe, expect, it, vi } from 'vitest';
import { denyAllPermissions, type PermissionSession } from './permissions';
import { lockDownSession } from './sessionLockdown';

type RequestHandler = Parameters<PermissionSession['setPermissionRequestHandler']>[0];
type CheckHandler = Parameters<PermissionSession['setPermissionCheckHandler']>[0];

function fakeSession() {
  const handlers: { request?: RequestHandler; check?: CheckHandler; beforeRequest?: unknown } = {};
  const session = {
    setPermissionRequestHandler: (handler: RequestHandler) => {
      handlers.request = handler;
    },
    setPermissionCheckHandler: (handler: CheckHandler) => {
      handlers.check = handler;
    },
    webRequest: {
      onBeforeRequest: (listener: unknown) => {
        handlers.beforeRequest = listener;
      },
    },
  };
  return { session, handlers };
}

// Electron asks for the camera and microphone as `media`, and names which in
// the details: `mediaTypes` for a request, `mediaType` for a check.
const PERMISSIONS = [
  { name: 'camera', permission: 'media', request: { mediaTypes: ['video'] }, check: { mediaType: 'video' } },
  { name: 'microphone', permission: 'media', request: { mediaTypes: ['audio'] }, check: { mediaType: 'audio' } },
  { name: 'notifications', permission: 'notifications', request: {}, check: {} },
  { name: 'geolocation', permission: 'geolocation', request: {}, check: {} },
] as const;

const ORIGIN = 'app://renderer';

function expectDenied(handlers: ReturnType<typeof fakeSession>['handlers'], entry: (typeof PERMISSIONS)[number]) {
  const callback = vi.fn();
  handlers.request!({}, entry.permission, callback, entry.request);
  expect(callback).toHaveBeenCalledExactlyOnceWith(false);
  expect(handlers.check!({}, entry.permission, ORIGIN, entry.check)).toBe(false);
}

describe('denyAllPermissions', () => {
  it.each(PERMISSIONS)('denies $name through both handlers', (entry) => {
    const { session, handlers } = fakeSession();
    denyAllPermissions(session);
    expectDenied(handlers, entry);
  });
});

describe('lockDownSession', () => {
  it('installs the network filter and denies every permission, as main.ts uses it', () => {
    const { session, handlers } = fakeSession();
    const blocked: string[] = [];
    lockDownSession(session, (url) => blocked.push(url));

    const filter = handlers.beforeRequest as (details: { url: string }, callback: (response: object) => void) => void;
    const callback = vi.fn();
    filter({ url: 'https://example.com/' }, callback);
    expect(callback).toHaveBeenCalledExactlyOnceWith({ cancel: true });
    expect(blocked).toEqual(['https://example.com/']);
    for (const entry of PERMISSIONS) expectDenied(handlers, entry);
  });
});
