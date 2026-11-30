// @vitest-environment jsdom

import './notes/testDom';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NoteRecord, RepoDashboardApi } from '../shared/types';
import { App } from './App';

afterEach(cleanup);

// Every async call stays pending, so the test sees only the first render.
const api = new Proxy({} as RepoDashboardApi, {
  get: (_target, name) => {
    if (name === 'onScanEvent') return () => () => {};
    if (name === 'startScan') return () => {};
    return () => new Promise(() => {});
  },
});

describe('App note links', () => {
  it('opens a link in an orphaned note through the preload bridge', async () => {
    const note: NoteRecord = {
      id: 'n1',
      realpath: '/old/app',
      normalizedOriginUrl: null,
      lastKnownPath: '/old/app',
      lastKnownRemote: null,
      text: 'See [docs](https://example.com/docs)',
      updatedAt: '2026-11-01T00:00:00.000Z',
      orphaned: true,
    };
    const openNoteLink = vi.fn(async () => ({ ok: true as const }));
    const withNotes = new Proxy(api, {
      get: (target, name, receiver) => {
        if (name === 'listOrphanedNotes') return async () => [note];
        if (name === 'openNoteLink') return openNoteLink;
        return Reflect.get(target, name, receiver);
      },
    });
    render(<App api={withNotes} />);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Views' })).getByRole('button', { name: 'Orphaned notes' }));
    await act(async () => {});
    const link = within(screen.getByTestId('orphan-text')).getByRole('link', { name: 'docs' });
    expect(fireEvent.click(link)).toBe(false);
    expect(openNoteLink).toHaveBeenCalledWith('https://example.com/docs');
  });
});

describe('App header', () => {
  it('opens the Legend from the header', () => {
    render(<App api={api} />);
    fireEvent.click(within(screen.getByRole('banner')).getByRole('button', { name: 'Legend' }));
    expect(screen.getByRole('dialog', { name: 'Legend' })).toBeTruthy();
  });
});
