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

  // ADR-0034 clause 3: icons are vendored, never installed.
  it.each(['lucide-react', 'react-icons', '@fortawesome/fontawesome-svg-core', '@fortawesome/free-solid-svg-icons'])(
    'flags the icon package %s in every dependency field',
    (name) => {
      for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
        expect(findForbidden({ [field]: { [name]: '1.0.0' } }, [])).toEqual([`package.json ${field}: ${name}`]);
      }
    },
  );

  it.each([
    ['@tabler/icons-react', true],
    ['@mui/icons-material', true],
    ['@radix-ui/react-icons', true],
    ['@heroicons/react', true],
    ['@primer/octicons-react', true],
    ['react-feather', true],
    ['feather-icons', true],
    ['@iconify/react', true],
    ['font-awesome', true],
    ['icon', true],
    ['@stylexjs/stylex', false],
    ['iconv-lite', false],
    ['lexicon', false],
    ['@fontsource/inter', false],
  ])('treats the dependency %s as an icon package: %s', (name, forbidden) => {
    expect(findForbidden({ dependencies: { [name]: '1' } }, [])).toHaveLength(forbidden ? 1 : 0);
  });

  it('does not read source strings such as test ids as icon packages', () => {
    const text = `<span data-testid="refresh-icon" />; const h = 'var(--size-icon-sm)'; const f = 'icons/Gear';`;
    expect(findForbidden({}, [{ file: 'src/x.tsx', text }])).toEqual([]);
  });

  it('passes clean inputs', () => {
    const problems = findForbidden(
      { dependencies: { electron: '1', picomatch: '1' } },
      [{ file: 'src/x.ts', text: "import { app } from 'electron';" }],
    );
    expect(problems).toEqual([]);
  });
});
