import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '../../shared/types';
import { registerOpenExternalIpc } from './openExternal';

const shell = vi.hoisted(() => ({ openExternal: vi.fn(async () => {}) }));
vi.mock('electron', () => ({ shell }));

beforeEach(() => {
  shell.openExternal.mockReset();
  shell.openExternal.mockResolvedValue(undefined);
});

function register(openExternal?: (url: string) => Promise<void>) {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  registerOpenExternalIpc({
    ipcMain: { handle: (channel, listener) => handlers.set(channel, listener) },
    ...(openExternal === undefined ? {} : { openExternal }),
  });
  expect([...handlers.keys()]).toEqual(['notes:openExternal']);
  return (url: unknown) => handlers.get(IPC_CHANNELS.notesOpenExternal)!({}, url);
}

describe('notes:openExternal', () => {
  it.each([
    { url: 'https://example.com/a?b=1', opened: 'https://example.com/a?b=1' },
    { url: 'http://example.com', opened: 'http://example.com/' },
    { url: 'mailto:me@example.com', opened: 'mailto:me@example.com' },
    { url: 'HTTPS://Example.COM/x', opened: 'https://example.com/x' },
  ])('opens $url with shell.openExternal', async ({ url, opened }) => {
    const open = register();
    await expect(open(url)).resolves.toEqual({ ok: true });
    expect(shell.openExternal.mock.calls).toEqual([[opened]]);
  });

  it.each([
    'javascript:alert(1)',
    'file:///Applications/Calculator.app',
    'vscode://file/etc/passwd',
    'ftp://example.com',
    'tel:123',
    'app://bundle/index.html',
    'data:text/html,hi',
    '/relative',
    'not a url',
    '',
    null,
    42,
    { href: 'https://example.com' },
  ])('refuses %s and opens nothing', async (url) => {
    const open = register();
    await expect(open(url)).resolves.toEqual({ ok: false, code: 'REFUSED' });
    expect(shell.openExternal).not.toHaveBeenCalled();
  });

  it('answers FAILED when the system cannot open the URL', async () => {
    const open = register(async () => {
      throw new Error('no handler');
    });
    await expect(open('https://example.com')).resolves.toEqual({ ok: false, code: 'FAILED' });
  });
});
