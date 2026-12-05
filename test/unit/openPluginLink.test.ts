// Drives openPluginLink with a fake dialog and a fake openExternal, so each
// test sees whether a URL reached the user and the browser (ADR-0049 clause 6).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageBoxOptions } from 'electron';

const electron = vi.hoisted(() => ({
  getFocusedWindow: vi.fn(),
  showMessageBox: vi.fn(),
  openExternal: vi.fn(),
}));

vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: electron.getFocusedWindow },
  dialog: { showMessageBox: electron.showMessageBox },
  shell: { openExternal: electron.openExternal },
}));

const { defaultOpenPluginLinkDeps, openPluginLink } = await import('../../src/main/plugins/openPluginLink');

const PROMPT = 'Open this link from a plugin in your browser?';

function fakeDeps(response: number) {
  return {
    showMessageBox: vi.fn(async (_options: MessageBoxOptions) => ({ response })),
    openExternal: vi.fn(async (_url: string) => {}),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('a URL main refuses before any dialog', () => {
  it.each([
    { name: 'http:', url: 'http://example.com/' },
    { name: 'javascript:', url: 'javascript:alert(1)' },
    { name: 'file:', url: 'file:///etc/passwd' },
    { name: 'data:', url: 'data:text/html,x' },
    { name: 'mailto:', url: 'mailto:a@b' },
    { name: 'an unparsable string', url: 'not a url' },
    { name: 'an empty string', url: '' },
    { name: 'a host with a bad port', url: 'https://example.com:port/' },
    { name: 'a newline the parser would drop', url: 'https://example.com/\nhttps://good.example/' },
    { name: 'a tab the parser would drop', url: 'https://exa\tmple.com/' },
    { name: 'a leading space the parser would trim', url: ' https://example.com/' },
    { name: 'a trailing space the parser would trim', url: 'https://example.com/ ' },
    { name: 'a NUL character', url: 'https://example.com/\u0000' },
    { name: 'a right-to-left override', url: 'https://example.com/‮gpj.exe' },
    { name: 'a no-break space', url: 'https://example.com/ a' },
    { name: 'undefined', url: undefined },
    { name: 'a number', url: 42 },
    { name: 'an object with an href', url: { href: 'https://example.com/' } },
  ])('refuses $name without a dialog or openExternal', async ({ url }) => {
    const deps = fakeDeps(1);
    await expect(openPluginLink(url, deps)).resolves.toEqual({ ok: false, reason: 'REFUSED' });
    expect(deps.showMessageBox).not.toHaveBeenCalled();
    expect(deps.openExternal).not.toHaveBeenCalled();
  });
});

describe('an https URL', () => {
  // For some rows `new URL(url).href` differs from the input, such as by adding
  // a trailing slash or lowercasing the host, so they show the dialog and
  // openExternal get the raw string.
  it.each([
    'https://example.com',
    'https://example.com/path?q=1#frag',
    'HTTPS://Example.COM/A',
    'https://user:pw@host/',
    'https://user@example.com:8443/x',
  ])('shows %j in full and opens exactly it when the user picks Open', async (url) => {
    const deps = fakeDeps(1);
    await expect(openPluginLink(url, deps)).resolves.toEqual({ ok: true });
    expect(deps.showMessageBox.mock.calls).toEqual([
      [
        {
          type: 'question',
          message: `${PROMPT}\n\n${url}`,
          buttons: ['Cancel', 'Open'],
          cancelId: 0,
          defaultId: 0,
          noLink: true,
        },
      ],
    ]);
    expect(deps.openExternal.mock.calls).toEqual([[url]]);
  });

  it('keeps userinfo in the dialog message', async () => {
    const deps = fakeDeps(0);
    await openPluginLink('https://user:pw@host/', deps);
    expect(deps.showMessageBox.mock.calls[0]![0].message).toContain('https://user:pw@host/');
  });

  it.each([
    { name: 'picks Cancel', response: 0 },
    { name: 'closes the dialog another way', response: 2 },
  ])('opens nothing when the user $name', async ({ response }) => {
    const deps = fakeDeps(response);
    await expect(openPluginLink('https://example.com/', deps)).resolves.toEqual({ ok: false, reason: 'CANCELLED' });
    expect(deps.showMessageBox).toHaveBeenCalledTimes(1);
    expect(deps.openExternal).not.toHaveBeenCalled();
  });

  it('returns FAILED when openExternal throws after the user picks Open', async () => {
    const deps = fakeDeps(1);
    deps.openExternal.mockRejectedValueOnce(new Error('no browser'));
    await expect(openPluginLink('https://example.com/', deps)).resolves.toEqual({ ok: false, reason: 'FAILED' });
  });
});

describe('the default Electron dependencies', () => {
  const options: MessageBoxOptions = { message: 'm', buttons: ['Cancel', 'Open'] };

  it('shows the dialog on the focused window', async () => {
    const window = { id: 1 };
    electron.getFocusedWindow.mockReturnValueOnce(window);
    electron.showMessageBox.mockResolvedValueOnce({ response: 1 });
    await expect(defaultOpenPluginLinkDeps.showMessageBox(options)).resolves.toEqual({ response: 1 });
    expect(electron.showMessageBox.mock.calls).toEqual([[window, options]]);
  });

  it('shows the dialog without a parent when no window has focus', async () => {
    electron.getFocusedWindow.mockReturnValueOnce(null);
    electron.showMessageBox.mockResolvedValueOnce({ response: 0 });
    await expect(defaultOpenPluginLinkDeps.showMessageBox(options)).resolves.toEqual({ response: 0 });
    expect(electron.showMessageBox.mock.calls).toEqual([[options]]);
  });

  it('opens the URL through shell.openExternal', async () => {
    electron.openExternal.mockResolvedValueOnce(undefined);
    await defaultOpenPluginLinkDeps.openExternal('https://example.com/');
    expect(electron.openExternal.mock.calls).toEqual([['https://example.com/']]);
  });

  it('is what openPluginLink uses when given no dependencies', async () => {
    electron.getFocusedWindow.mockReturnValueOnce(null);
    electron.showMessageBox.mockResolvedValueOnce({ response: 1 });
    electron.openExternal.mockResolvedValueOnce(undefined);
    await expect(openPluginLink('https://user:pw@host/')).resolves.toEqual({ ok: true });
    expect(electron.showMessageBox.mock.calls[0]![0].message).toBe(`${PROMPT}\n\nhttps://user:pw@host/`);
    expect(electron.openExternal.mock.calls).toEqual([['https://user:pw@host/']]);
  });
});
