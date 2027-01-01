// The stats primitive measured in Chromium: each stat is as wide as its text,
// with `--space-group` between stats. Six short stats share one row at a 960px
// content width and wrap onto more rows at 360px, and nothing scrolls sideways.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { Stats } from '../../plugins/Stats';

afterEach(cleanup);

/** What `column-gap` computes to when set to `var(token)`, so Chromium resolves the token chain. */
function tokenGap(token: string): number {
  const probe = document.createElement('div');
  probe.style.setProperty('column-gap', `var(${token})`);
  document.body.append(probe);
  const value = parseFloat(getComputedStyle(probe).columnGap);
  probe.remove();
  expect(value).toBeGreaterThan(0);
  return value;
}

/** The width of an element's text as drawn, whatever the width of its box. */
function textWidth(element: Element): number {
  const range = document.createRange();
  range.selectNodeContents(element);
  return range.getBoundingClientRect().width;
}

const VALUES = ['7', '1234', '12.5 MB', 'twelve chars', 'main-branch1', '3 of 12 done'];

function renderStats(width: string, values: readonly string[] = VALUES) {
  render(
    <div style={{ width }}>
      <Stats primitive={{ type: 'stats', items: values.map((value, index) => ({ label: `Stat ${index}`, value })) }} />
    </div>,
  );
  return screen.getAllByRole('definition').map((value) => value.parentElement!);
}

function expectNoSidewaysScroll() {
  const page = document.scrollingElement!;
  expect(page.scrollWidth).toBeLessThanOrEqual(page.clientWidth);
  const list = document.querySelector('dl')!;
  expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth);
}

it('puts six stats of up to 12 characters on one row at 960px, each as wide as its text, --space-group apart', () => {
  expect(Math.max(...VALUES.map((value) => value.length))).toBe(12);
  const cells = renderStats('960px');
  expect(cells).toHaveLength(6);
  const boxes = cells.map((cell) => cell.getBoundingClientRect());

  expect(new Set(boxes.map((box) => box.top)).size).toBe(1);
  for (const cell of cells) {
    const content = Math.max(...[...cell.children].map(textWidth));
    expect(cell.getBoundingClientRect().width).toBeCloseTo(content, 0);
  }
  // The stats differ in width, so no column width is shared.
  expect(new Set(boxes.map((box) => Math.round(box.width))).size).toBeGreaterThan(1);
  const gap = tokenGap('--space-group');
  for (let index = 1; index < boxes.length; index += 1) {
    expect(boxes[index]!.left - boxes[index - 1]!.right).toBeCloseTo(gap, 1);
  }
  expectNoSidewaysScroll();
});

it('wraps the same stats onto more rows at 360px with no sideways scroll', () => {
  const cells = renderStats('360px');
  const tops = new Set(cells.map((cell) => cell.getBoundingClientRect().top));
  expect(tops.size).toBeGreaterThan(1);
  const list = document.querySelector('dl')!.getBoundingClientRect();
  for (const cell of cells) expect(cell.getBoundingClientRect().right).toBeLessThanOrEqual(list.right + 0.5);
  expectNoSidewaysScroll();
});

it('breaks a value longer than the container inside it, with no sideways scroll', () => {
  const long = 'x'.repeat(200);
  const [cell] = renderStats('360px', [long]);
  const value = screen.getByRole('definition');
  expect(value.textContent).toBe(long);
  expect(cell!.getBoundingClientRect().width).toBeLessThanOrEqual(360);
  expect(value.getBoundingClientRect().height).toBeGreaterThan(screen.getByRole('term').getBoundingClientRect().height * 2);
  expectNoSidewaysScroll();
});
