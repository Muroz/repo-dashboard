// The Settings sections, measured in Chromium: each one sits exactly
// `--space-section` below the one before it (ADR-0070 clause 4).

import { cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { PluginSummary } from '../../shared/types';
import { renderFixedSettings } from '../views/settings/settingsTesting';

afterEach(cleanup);

const PLUGIN: PluginSummary = {
  path: '/plugins/flows',
  kind: 'folder',
  enabled: true,
  status: 'Enabled',
  name: 'Flows',
  version: '1.0.0',
  describe: null,
};

/** What `property` computes to when set to `var(token)`, so Chromium resolves the token chain. */
function resolved(property: string, token: string): string {
  const probe = document.createElement('div');
  probe.style.setProperty(property, `var(${token})`);
  document.body.append(probe);
  const value = getComputedStyle(probe).getPropertyValue(property);
  probe.remove();
  expect(value).not.toBe('');
  return value;
}

describe('Settings section spacing', () => {
  it('puts --space-section between each pair of consecutive sections', async () => {
    const { container } = await renderFixedSettings({
      plugins: [PLUGIN],
      pluginSections: [{ pluginPath: PLUGIN.path, title: 'Flows settings', fields: [], values: {} }],
    });
    const space = parseFloat(resolved('row-gap', '--space-section'));
    expect(space).toBeGreaterThan(0);

    const sections = [...container.firstElementChild!.querySelectorAll(':scope > section')];
    expect(sections.map((section) => section.querySelector('h2')?.textContent)).toEqual([
      'Roots',
      'Ignore patterns',
      'Skip list',
      'Groups',
      'Fetch on refresh',
      'Allow fast-forward',
      'Show issue and pull request counts',
      'Theme',
      'Plugins',
      'Flows settings',
    ]);
    for (let index = 1; index < sections.length; index += 1) {
      const previous = sections[index - 1]!.getBoundingClientRect();
      const next = sections[index]!.getBoundingClientRect();
      expect(Math.abs(next.top - previous.bottom - space)).toBeLessThanOrEqual(0.5);
    }
  });
});

describe('Settings section titles', () => {
  // Only a plugin's section title is text the app doesn't choose, but every
  // title shares one SectionHeading rule, so each one must wrap.
  const LONG = 'x'.repeat(400);

  it('wraps every section title, including a long unbroken plugin title, inside its section', async () => {
    const { container } = await renderFixedSettings({
      plugins: [PLUGIN],
      pluginSections: [{ pluginPath: PLUGIN.path, title: LONG, fields: [], values: {} }],
    });
    const sections = [...container.firstElementChild!.querySelectorAll(':scope > section')];
    expect(sections).toHaveLength(10);
    for (const section of sections) {
      const heading = section.querySelector('h2')!;
      expect(getComputedStyle(heading).overflowWrap).toBe('anywhere');
      expect(heading.scrollWidth).toBeLessThanOrEqual(heading.clientWidth);
      expect(heading.getBoundingClientRect().right).toBeLessThanOrEqual(section.getBoundingClientRect().right + 0.5);
    }
    expect(sections.at(-1)!.querySelector('h2')!.textContent).toBe(LONG);
  });
});
