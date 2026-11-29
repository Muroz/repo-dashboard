// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RepoDashboardApi, ScanEvent } from '../../shared/types';
import { App } from '../App';
import { createScanStore } from '../store/scanStore';

function fakeApi() {
  let listener: ((event: ScanEvent) => void) | null = null;
  const unsubscribe = vi.fn(() => {
    listener = null;
  });
  const api = {
    startScan: vi.fn(),
    onScanEvent: vi.fn((next: (event: ScanEvent) => void) => {
      listener = next;
      return unsubscribe;
    }),
  } satisfies RepoDashboardApi;
  const emit = (...events: ScanEvent[]) =>
    act(() => {
      for (const event of events) listener?.(event);
    });
  return { api, emit, unsubscribe };
}

function found(id: string): ScanEvent {
  const name = id.split('/').pop() ?? id;
  return { type: 'repoFound', id, name, path: id, realpath: id, displayPath: id, maybeWorktree: false };
}

afterEach(cleanup);

describe('App', () => {
  it('starts a scan on mount and unsubscribes on unmount', () => {
    const { api, unsubscribe } = fakeApi();
    const { unmount } = render(<App api={api} store={createScanStore()} />);
    expect(api.onScanEvent).toHaveBeenCalledTimes(1);
    expect(api.startScan).toHaveBeenCalledTimes(1);
    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('disables Refresh with a spinner from scanStarted to scanFinished and sends no IPC for clicks meanwhile', () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    api.startScan.mockClear();
    const button = screen.getByRole<HTMLButtonElement>('button', { name: /refresh/i });

    emit({ type: 'scanStarted', roots: ['/code'] });
    expect(button.disabled).toBe(true);
    expect(screen.queryByRole('progressbar', { name: 'Scanning' })).not.toBeNull();
    fireEvent.click(button);
    fireEvent.click(button);
    expect(api.startScan).not.toHaveBeenCalled();

    emit({ type: 'scanFinished' });
    expect(button.disabled).toBe(false);
    expect(screen.queryByRole('progressbar')).toBeNull();
    fireEvent.click(button);
    expect(api.startScan).toHaveBeenCalledTimes(1);

    // After `scanStarted` arrives, the button is disabled again, so clicks send
    // no IPC. The main process drops clicks that land before it (ADR-0003 clause 7).
    emit({ type: 'scanStarted', roots: ['/code'] });
    fireEvent.click(button);
    expect(api.startScan).toHaveBeenCalledTimes(1);
  });

  it('shows a loading placeholder, then details or an inline error, for each entry', () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    emit({ type: 'scanStarted', roots: ['/code'] }, found('/code/a'), found('/code/b'));

    const list = screen.getByRole('list', { name: 'Repositories' });
    expect(within(list).getAllByRole('status', { name: 'Loading details' })).toHaveLength(2);

    emit({ type: 'repoError', id: '/code/b', message: 'git status failed' });
    expect(within(list).getAllByRole('status', { name: 'Loading details' })).toHaveLength(1);
    expect(within(list).queryByText('git status failed')).not.toBeNull();
    expect(within(list).queryByText('/code/a')).not.toBeNull();
  });

  it('shows a root error inline and still lists the other entries', () => {
    const { api, emit } = fakeApi();
    render(<App api={api} store={createScanStore()} />);
    emit(
      { type: 'scanStarted', roots: ['/missing', '/code'] },
      { type: 'rootError', path: '/missing', code: 'ENOENT', message: 'no such folder' },
      found('/code/a'),
      { type: 'scanFinished' },
    );

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('/missing');
    expect(alert.textContent).toContain('no such folder');
    expect(within(screen.getByRole('list', { name: 'Repositories' })).queryByText('a')).not.toBeNull();
  });
});
