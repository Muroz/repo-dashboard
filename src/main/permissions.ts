// The dashboard needs no browser permission, so it turns down every one:
// camera, microphone, notifications, geolocation and any Chromium adds later.

// A structural subset of Electron's Session, so tests can pass a fake.
export interface PermissionSession {
  setPermissionRequestHandler(
    handler: (
      webContents: unknown,
      permission: string,
      callback: (granted: boolean) => void,
      details?: unknown,
    ) => void,
  ): void;
  setPermissionCheckHandler(
    handler: (webContents: unknown, permission: string, requestingOrigin?: string, details?: unknown) => boolean,
  ): void;
}

/** Denies every permission request and answers every permission check with `false`. */
export function denyAllPermissions(session: PermissionSession): void {
  session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);
}
