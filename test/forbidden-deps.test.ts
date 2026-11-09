import { describe, expect, it } from 'vitest';
import { findForbidden, isForbiddenPackage } from '../scripts/check-forbidden-deps.mts';

describe('findForbidden', () => {
  it.each([
    'electron-updater',
    '@sentry/electron',
    'analytics',
    'universal-analytics',
    'mixpanel',
    'mixpanel-browser',
    'posthog-js',
    '@segment/analytics-node',
    '@amplitude/analytics-browser',
  ])('flags %s in package.json', (name) => {
    expect(findForbidden({ dependencies: { [name]: '1.0.0' } }, [])).toHaveLength(1);
  });

  it('checks every dependency field', () => {
    const problems = findForbidden(
      {
        devDependencies: { '@sentry/node': '1' },
        optionalDependencies: { 'posthog-node': '1' },
        bundleDependencies: ['mixpanel'],
      },
      [],
    );
    expect(problems).toHaveLength(3);
  });

  it.each([
    ["import * as Sentry from '@sentry/electron/main';", '@sentry/electron'],
    ['const { autoUpdater } = require("electron-updater");', 'electron-updater'],
    ['crashReporter.start({ submitURL: "" });', 'crashReporter.start'],
    ['import { autoUpdater } from "electron";', 'autoUpdater'],
  ])('flags source %s', (text, expected) => {
    const problems = findForbidden({}, [{ file: 'src/x.ts', text }]);
    expect(problems.some((p) => p.includes(expected))).toBe(true);
  });

  // Packages on no fixed list, caught by the words in their names.
  it.each([
    '@vercel/analytics',
    'react-ga4-analytics',
    'some-telemetry-sdk',
    '@acme/usage-tracker',
    'electron-crash-reporter',
    '@heap/heap-js',
    'logrocket',
    'Mixpanel',
  ])('flags %s even though it is not listed by name', (name) => {
    expect(isForbiddenPackage(name)).toBe(true);
  });

  it.each(['electron', 'heapdump', 'picomatch', 'esbuild', '@types/node'])(
    'allows %s',
    (name) => {
      expect(isForbiddenPackage(name)).toBe(false);
    },
  );

  it('passes clean inputs', () => {
    const problems = findForbidden(
      { dependencies: { electron: '1', picomatch: '1' } },
      [{ file: 'src/x.ts', text: "import { app } from 'electron';" }],
    );
    expect(problems).toEqual([]);
  });
});
