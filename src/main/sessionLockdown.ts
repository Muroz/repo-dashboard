// Everything `main.ts` installs on the default session before it opens a
// window, in one function a test can call with a fake session.

import { installNetworkLockdown, type LockdownSession } from './network';
import { denyAllPermissions, type PermissionSession } from './permissions';

export function lockDownSession(
  session: LockdownSession & PermissionSession,
  onBlocked?: (url: string) => void,
): void {
  installNetworkLockdown(session, onBlocked);
  denyAllPermissions(session);
}
