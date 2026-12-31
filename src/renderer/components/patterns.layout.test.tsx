// The shared page patterns, measured in Chromium: heading sizes come from the
// heading ramp, the empty-state line is muted, the title and context sit
// `--space-item` apart, and a long context stays on one line (ADR-0070
// clause 3, ADR-0071 clauses 2 and 8, ADR-0019 clause 2).

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { EmptyState } from './patterns/EmptyState';
import { PageHeader } from './patterns/PageHeader';
import { SectionHeading } from './patterns/SectionHeading';

afterEach(cleanup);

/**
 * What `property` computes to when set to `var(token)`. A probe element lets
 * Chromium resolve the token chain and normalise the value, for example a
 * palette colour to `rgb(…)`.
 */
function resolved(property: string, token: string): string {
  const probe = document.createElement('div');
  probe.style.setProperty(property, `var(${token})`);
  document.body.append(probe);
  const value = getComputedStyle(probe).getPropertyValue(property);
  probe.remove();
  expect(value).not.toBe('');
  return value;
}

describe('heading and muted text styles', () => {
  it('sizes the PageHeader h1 from the page-title tokens', () => {
    render(<PageHeader title="Jobs" />);
    const style = getComputedStyle(screen.getByRole('heading', { level: 1 }));
    expect(style.fontSize).toBe(resolved('font-size', '--font-size-page-title'));
    expect(style.fontWeight).toBe(resolved('font-weight', '--font-weight-page-title'));
  });

  it('sizes the SectionHeading h2 from the section-heading tokens', () => {
    render(<SectionHeading>Deliveries</SectionHeading>);
    const style = getComputedStyle(screen.getByRole('heading', { level: 2 }));
    expect(style.fontSize).toBe(resolved('font-size', '--font-size-section-heading'));
    expect(style.fontWeight).toBe(resolved('font-weight', '--font-weight-section-heading'));
  });

  it('keeps the two heading levels apart', () => {
    expect(parseFloat(resolved('font-size', '--font-size-page-title'))).toBeGreaterThan(
      parseFloat(resolved('font-size', '--font-size-section-heading')),
    );
  });

  it('draws the EmptyState line in the muted text colour', () => {
    render(<EmptyState message="No running jobs." />);
    const color = getComputedStyle(screen.getByText('No running jobs.')).color;
    expect(color).toBe(resolved('color', '--color-text-muted'));
    expect(color).not.toBe(resolved('color', '--color-text'));
  });
});

describe('PageHeader layout', () => {
  it('puts --space-item between the title and the context line', () => {
    render(<PageHeader title="Repo" context="~/code/repo" />);
    const title = screen.getByRole('heading', { level: 1 }).getBoundingClientRect();
    const context = screen.getByText('~/code/repo').getBoundingClientRect();
    const space = parseFloat(resolved('row-gap', '--space-item'));
    expect(space).toBeGreaterThan(0);
    expect(context.top - title.bottom).toBeCloseTo(space, 1);
  });

  it('shows a context wider than its box on one line, cut with an ellipsis', () => {
    const short = 'main';
    const long = Array.from({ length: 40 }, () => 'a-very-long-branch-name').join(' ');
    render(
      <div style={{ width: 'calc(var(--space-8) * 6)' }}>
        <PageHeader title="Short" context={short} />
        <PageHeader title="Long" context={long} />
      </div>,
    );
    const shortLine = screen.getByText(short);
    const longLine = screen.getByText(long);
    expect(longLine.scrollWidth).toBeGreaterThan(longLine.clientWidth);
    expect(longLine.getBoundingClientRect().height).toBe(shortLine.getBoundingClientRect().height);
    const style = getComputedStyle(longLine);
    expect(style.whiteSpace).toBe('nowrap');
    expect(style.textOverflow).toBe('ellipsis');
    expect(longLine.getBoundingClientRect().right).toBeLessThanOrEqual(
      longLine.closest('header')!.getBoundingClientRect().right,
    );
  });
});
