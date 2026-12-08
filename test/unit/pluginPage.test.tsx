// @vitest-environment jsdom
// A plugin page draws exactly the primitives the plugin returns: given an
// empty result, the repo page and the nav page show their own chrome and
// nothing else, with no empty-state message (ADR-0058 clause 14).

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginRunResult, PluginStatus } from '../../src/shared/types';
import { PluginNavPage } from '../../src/renderer/plugins/PluginNavPage';
import { PluginRepoPage } from '../../src/renderer/plugins/PluginRepoPage';

afterEach(() => {
  cleanup();
});

const EMPTY: PluginRunResult<PluginStatus> = { ok: true, value: { protocolVersion: 0, primitives: [] } };
const settle = () => act(async () => {});

/** The page's region, with the visible text of each element that holds text, in order. */
function pageTexts(): string[] {
  const region = screen.getByRole('region');
  return [...region.querySelectorAll('*')]
    .filter((element) => [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent!.trim() !== ''))
    .map((element) => element.textContent!.trim());
}

describe('a plugin page with no primitives', () => {
  it('the repo page shows only its Back button, title and repo name', async () => {
    const openPage = vi.fn().mockResolvedValue(EMPTY);
    render(
      <PluginRepoPage
        openPage={openPage}
        pluginPath="/plugins/alpha"
        pageId="overview"
        repoRealpath="/code/app"
        title="Overview"
        repoName="app"
        onBack={() => {}}
      />,
    );
    await settle();
    expect(openPage).toHaveBeenCalledOnce();
    expect(screen.queryByRole('status')).toBeNull();
    expect(pageTexts()).toEqual(['Back', 'Overview', 'app']);
    expect(screen.getByRole('region').textContent).toBe('BackOverviewapp');
  });

  it('the nav page shows only its title and Refresh button', async () => {
    const openPage = vi.fn().mockResolvedValue(EMPTY);
    render(<PluginNavPage openPage={openPage} pluginPath="/plugins/alpha" pageId="board" title="Board" />);
    await settle();
    expect(openPage).toHaveBeenCalledOnce();
    expect(screen.queryByRole('status')).toBeNull();
    expect(pageTexts()).toEqual(['Board', 'Refresh']);
    expect(screen.getByRole('region').textContent).toBe('BoardRefresh');
  });
});
