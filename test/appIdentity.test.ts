import path from 'node:path';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  APP_NAME,
  LEGACY_USERDATA_DIRNAME,
  configureAppIdentity,
  type IdentityApp,
} from '../src/main/appIdentity';

const pkg = JSON.parse(readFileSync(path.join(__dirname, '../package.json'), 'utf8')) as {
  name: string;
  productName?: string;
};

const APP_DATA = '/fake/Library/Application Support';

// Mimics Electron: userData defaults to `<appData>/<app name>` unless set, and
// the app name comes from `productName`, falling back to `name`. A
// `--user-data-dir` switch sets userData before the main entry runs.
function fakeApp(
  productName: string | undefined,
  userDataSwitch?: string,
): IdentityApp & {
  calls: string[];
  getPath(name: 'appData' | 'userData'): string;
} {
  let name = productName ?? pkg.name;
  let userData: string | undefined = userDataSwitch;
  const calls: string[] = [];
  return {
    calls,
    commandLine: { hasSwitch: (which) => which === 'user-data-dir' && userDataSwitch !== undefined },
    getPath: (which: 'appData' | 'userData') =>
      which === 'appData' ? APP_DATA : (userData ?? path.join(APP_DATA, name)),
    setPath: (_which, value) => {
      calls.push('setPath');
      userData = value;
    },
    setName: (value) => {
      calls.push('setName');
      name = value;
    },
  };
}

describe('app identity', () => {
  it('names the product Repo Dashboard and keeps the package name', () => {
    expect(pkg.productName).toBe('Repo Dashboard');
    expect(APP_NAME).toBe('Repo Dashboard');
    expect(pkg.name).toBe(LEGACY_USERDATA_DIRNAME);
  });

  it('pins userData before it renames the app', () => {
    const app = fakeApp(pkg.productName);
    configureAppIdentity(app);
    expect(app.calls).toEqual(['setPath', 'setName']);
  });

  it('keeps userData in the folder it used before the rename', () => {
    const before = fakeApp(undefined).getPath('userData');
    const app = fakeApp(pkg.productName);
    configureAppIdentity(app);

    expect(before).toBe(path.join(APP_DATA, 'repo-dashboard'));
    expect(app.getPath('userData')).toBe(before);
    expect(app.getPath('userData')).not.toBe(path.join(APP_DATA, 'Repo Dashboard'));
  });

  it('passes setName the app name', () => {
    const setName = vi.fn();
    configureAppIdentity({
      getPath: () => APP_DATA,
      setPath: vi.fn(),
      setName,
      commandLine: { hasSwitch: () => false },
    });
    expect(setName).toHaveBeenCalledWith('Repo Dashboard');
  });

  it.each([
    { label: 'no switch', userDataSwitch: undefined, expected: path.join(APP_DATA, 'repo-dashboard'), calls: ['setPath', 'setName'] },
    { label: '--user-data-dir', userDataSwitch: '/tmp/e2e/userData', expected: '/tmp/e2e/userData', calls: ['setName'] },
    { label: '--user-data-dir under appData', userDataSwitch: path.join(APP_DATA, 'other'), expected: path.join(APP_DATA, 'other'), calls: ['setName'] },
  ])('with $label, userData ends up at the right folder', ({ userDataSwitch, expected, calls }) => {
    const app = fakeApp(pkg.productName, userDataSwitch);
    configureAppIdentity(app);
    expect(app.getPath('userData')).toBe(expected);
    expect(app.calls).toEqual(calls);
  });
});
