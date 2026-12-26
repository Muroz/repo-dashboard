import type { BrowserWindowConstructorOptions } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { E2E_HIDDEN_WINDOW, hideDockForE2e, isE2eHiddenWindow, windowOptions } from './e2eLog';

const base: BrowserWindowConstructorOptions = {
  width: 1200,
  height: 800,
  title: 'Repo Dashboard',
  webPreferences: { preload: '/preload.js', contextIsolation: true, sandbox: true, spellcheck: false },
};
const baseCopy = structuredClone(base);

const hidden = { [E2E_HIDDEN_WINDOW]: '1' };

describe('windowOptions', () => {
  it('starts the window hidden and unthrottled while E2E_HIDDEN_WINDOW is 1', () => {
    expect(windowOptions(base, hidden, false)).toEqual({
      ...baseCopy,
      show: false,
      paintWhenInitiallyHidden: true,
      webPreferences: { ...baseCopy.webPreferences, backgroundThrottling: false },
    });
    expect(base).toEqual(baseCopy);
  });

  it('keeps every existing webPreferences key when hidden', () => {
    const { webPreferences } = windowOptions(base, hidden, false);
    expect(webPreferences).toMatchObject(baseCopy.webPreferences!);
  });

  it('sets webPreferences when the base has none', () => {
    expect(windowOptions({ width: 10 }, hidden, false).webPreferences).toEqual({ backgroundThrottling: false });
  });

  it.each([{}, { [E2E_HIDDEN_WINDOW]: '0' }, { [E2E_HIDDEN_WINDOW]: '' }, { [E2E_HIDDEN_WINDOW]: 'true' }])(
    'returns the base itself for %j',
    (env) => {
      expect(windowOptions(base, env, false)).toBe(base);
      expect(base).toEqual(baseCopy);
    },
  );

  it('returns the base itself in a packaged app even while E2E_HIDDEN_WINDOW is 1', () => {
    expect(windowOptions(base, hidden, true)).toBe(base);
  });

  it('reads process.env by default', () => {
    vi.stubEnv(E2E_HIDDEN_WINDOW, '1');
    try {
      expect(isE2eHiddenWindow()).toBe(true);
      expect(windowOptions(base).show).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('hideDockForE2e', () => {
  it('hides the Dock icon while E2E_HIDDEN_WINDOW is 1', () => {
    const hide = vi.fn();
    hideDockForE2e({ dock: { hide } }, hidden, false);
    expect(hide).toHaveBeenCalledOnce();
  });

  it.each([
    { env: {}, packaged: false },
    { env: { [E2E_HIDDEN_WINDOW]: '0' }, packaged: false },
    { env: hidden, packaged: true },
  ])('leaves the Dock icon for $env, packaged $packaged', ({ env, packaged }) => {
    const hide = vi.fn();
    hideDockForE2e({ dock: { hide } }, env, packaged);
    expect(hide).not.toHaveBeenCalled();
  });

  it('does nothing on a platform with no Dock', () => {
    expect(() => hideDockForE2e({}, hidden, false)).not.toThrow();
  });
});
