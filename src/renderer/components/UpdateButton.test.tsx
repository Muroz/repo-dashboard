// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastForwardRequest, FastForwardResult, RepoDetails } from '../../shared/types';
import { Button } from './patterns/Button';
import { FILTERS_NOTE, FastForwardProvider, UpdateButton, type FastForwardContextValue } from './UpdateButton';

const behind = (patch: Partial<RepoDetails> = {}): RepoDetails => ({
  head: { kind: 'branch', name: 'feature' },
  changes: { staged: 0, modified: 0, untracked: 3 },
  upstream: { name: 'upstream/feature', ahead: 0, behind: 1 },
  lastCommit: null,
  remoteUrl: null,
  webPageUrl: null,
  normalizedRemoteUrl: null,
  worktrees: [],
  projectTypes: [],
  ...patch,
});

function renderButton(details: RepoDetails, enabled = true) {
  const value: FastForwardContextValue & { api: { fastForward: ReturnType<typeof vi.fn> } } = {
    api: {
      fastForward: vi.fn(
        async (_request: FastForwardRequest): Promise<FastForwardResult> => ({ ok: true, details: behind() }),
      ),
    },
    enabled,
    onUpdated: vi.fn(),
  };
  const tree = (next: RepoDetails) => (
    <FastForwardProvider value={value}>
      <UpdateButton id="/code/app" name="app" details={next} />
    </FastForwardProvider>
  );
  const { rerender } = render(tree(details));
  return Object.assign(value, { rerender: (next: RepoDetails) => rerender(tree(next)) });
}

const settle = () => act(async () => {});

afterEach(cleanup);

describe('UpdateButton', () => {
  it('renders nothing without a provider', () => {
    const { container } = render(<UpdateButton id="/code/app" name="app" details={behind()} />);
    expect(container.innerHTML).toBe('');
  });

  it('renders nothing with the setting off', () => {
    renderButton(behind(), false);
    expect(screen.queryByTestId('update-button')).toBeNull();
  });

  it('shows Update for a branch only behind, with untracked files, and says "1 commit"', () => {
    renderButton(behind());
    fireEvent.click(screen.getByTestId('update-button'));
    expect(screen.getByTestId('update-confirm-text').textContent).toBe(
      'Fast-forward feature by 1 commit to match upstream/feature. This changes files in the repo.',
    );
  });

  it.each<[string, Partial<RepoDetails>]>([
    ['detached', { head: { kind: 'detached', shortHash: 'abc1234' } }],
    ['no upstream', { upstream: null }],
    ['ahead too', { upstream: { name: 'upstream/feature', ahead: 1, behind: 1 } }],
    ['up to date', { upstream: { name: 'upstream/feature', ahead: 0, behind: 0 } }],
    ['staged files', { changes: { staged: 1, modified: 0, untracked: 0 } }],
    ['modified files', { changes: { staged: 0, modified: 1, untracked: 0 } }],
  ])('shows no Update when %s', (_name, patch) => {
    renderButton(behind(patch));
    expect(screen.queryByTestId('update-button')).toBeNull();
    expect(screen.queryByTestId('update-filters')).toBeNull();
  });

  it('says why there is no Update when the repo defines its own filter (ADR-0009 clause 5)', () => {
    renderButton(behind({ definesFilters: true }));
    expect(screen.queryByTestId('update-button')).toBeNull();
    expect(screen.getByTestId('update-filters').textContent).toBe(FILTERS_NOTE);
  });

  it('passes the details main read again to onUpdated', async () => {
    const value = renderButton(behind());
    const fresh = behind({ upstream: { name: 'upstream/feature', ahead: 0, behind: 0 } });
    value.api.fastForward.mockResolvedValueOnce({ ok: true, details: fresh });
    fireEvent.click(screen.getByTestId('update-button'));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Update' }));
    await settle();
    expect(value.api.fastForward.mock.calls).toEqual([[{ realpath: '/code/app' }]]);
    expect(value.onUpdated).toHaveBeenCalledWith('/code/app', fresh);
  });

  it('disables both dialog buttons while the update runs', async () => {
    const value = renderButton(behind());
    let resolve!: (result: FastForwardResult) => void;
    value.api.fastForward.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    fireEvent.click(screen.getByTestId('update-button'));
    const dialog = screen.getByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Update' }));
    for (const name of ['Update', 'Cancel']) {
      expect(within(dialog).getByRole<HTMLButtonElement>('button', { name }).disabled).toBe(true);
    }
    await act(async () => resolve({ ok: false, code: 'NOT_ELIGIBLE', message: 'Refresh to see why.' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByTestId('update-error').textContent).toBe('Refresh to see why.');
    expect(value.onUpdated).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<RepoDetails>]>([
    ['still only behind', { upstream: { name: 'upstream/feature', ahead: 0, behind: 2 } }],
    ['no longer eligible', { changes: { staged: 0, modified: 1, untracked: 0 } }],
  ])('clears the error when new details arrive, %s', async (_name, patch) => {
    const value = renderButton(behind());
    value.api.fastForward.mockResolvedValueOnce({ ok: false, code: 'FAILED', message: 'fatal: no' });
    fireEvent.click(screen.getByTestId('update-button'));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Update' }));
    await settle();
    expect(screen.getByTestId('update-error').textContent).toBe('fatal: no');

    value.rerender(behind(patch));
    expect(screen.queryByTestId('update-error')).toBeNull();
  });

  it('renders the trigger, Cancel and Update as Button elements, with Radix props merged through asChild', () => {
    const classes = (variant: 'primary' | 'secondary') => {
      const { container, unmount } = render(<Button variant={variant}>Sample</Button>);
      const name = container.querySelector('button')!.className;
      unmount();
      return name;
    };
    renderButton(behind());
    const trigger = screen.getByTestId('update-button');
    // One native button that carries both Button's classes and Radix's state,
    // so the trigger rendered its Button child rather than a button of its own.
    expect(trigger.tagName).toBe('BUTTON');
    expect(trigger.getAttribute('data-state')).toBe('closed');
    expect(trigger.className).toBe(classes('secondary'));
    expect(within(trigger).queryAllByRole('button')).toEqual([]);

    fireEvent.click(trigger);
    const dialog = screen.getByRole('alertdialog');
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    expect(cancel.className).toBe(classes('secondary'));
    expect(within(cancel).queryAllByRole('button')).toEqual([]);
    expect(within(dialog).getByRole('button', { name: 'Update' }).className).toBe(classes('primary'));
    expect(trigger.getAttribute('data-state')).toBe('open');
  });

  it('puts focus on Cancel when the alert opens', async () => {
    renderButton(behind());
    fireEvent.click(screen.getByTestId('update-button'));
    await settle();
    expect(document.activeElement).toBe(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
  });

  it('closes without updating when Cancel is clicked', async () => {
    const value = renderButton(behind());
    fireEvent.click(screen.getByTestId('update-button'));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    await settle();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(value.api.fastForward).not.toHaveBeenCalled();
  });

  it('says the update failed when the bridge rejects', async () => {
    const value = renderButton(behind());
    value.api.fastForward.mockRejectedValueOnce(new Error('ipc down'));
    fireEvent.click(screen.getByTestId('update-button'));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Update' }));
    await settle();
    expect(screen.getByTestId('update-error').textContent).toBe('Could not update the repo.');
  });
});
