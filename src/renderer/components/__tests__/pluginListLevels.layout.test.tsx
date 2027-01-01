// The list primitive's heading levels measured in Chromium: the list title's
// SectionHeading is larger than a group label, a group label stands apart from
// row text, and its size and weight come from the group-label ramp tokens
// (ADR-0070 clause 2, ADR-0071 clause 5).

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { List } from '../../plugins/List';

afterEach(cleanup);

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

it('draws the list title larger than a group label, and a group label apart from row text with the ramp tokens', () => {
  render(
    <List
      primitive={{
        type: 'list',
        title: 'Branches',
        groups: [
          { title: 'Open', items: [{ title: 'main' }, { title: 'feature' }] },
          { title: 'Merged', items: [{ title: 'old' }] },
        ],
      }}
      foldScope={{ pluginPath: '/plugins/alpha', viewId: 'overview', repoRealpath: null }}
    />,
  );
  const title = getComputedStyle(screen.getByTestId('section-heading'));
  const headings = screen.getAllByRole('heading', { level: 3 });
  const labels = headings.map((label) => getComputedStyle(label));
  const row = getComputedStyle(screen.getByText('main'));
  expect(labels).toHaveLength(2);

  for (const label of labels) {
    expect(parseFloat(title.fontSize)).toBeGreaterThan(parseFloat(label.fontSize));
    expect(label.fontSize !== row.fontSize || label.fontWeight !== row.fontWeight).toBe(true);
    expect(label.fontSize).toBe(resolved('font-size', '--font-size-group-label'));
    expect(label.fontWeight).toBe(resolved('font-weight', '--font-weight-group-label'));
  }
  // The fold button inside each label keeps the label's size and weight, not the native button's.
  for (const heading of headings) {
    const button = getComputedStyle(heading.querySelector('button')!);
    expect(button.fontSize).toBe(resolved('font-size', '--font-size-group-label'));
    expect(button.fontWeight).toBe(resolved('font-weight', '--font-weight-group-label'));
  }
});
