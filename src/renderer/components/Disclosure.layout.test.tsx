// An open Disclosure must not clip what its content draws outside itself,
// such as a tooltip under the last card of a group section. It clips only
// while closed or while its height animates (ADR-0019 clause 6).

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Disclosure } from './Disclosure';

afterEach(cleanup);

/** A box that hangs below and to the right of the region, as a tooltip does. */
function Overhang() {
  return (
    <div style={{ position: 'relative', height: 20 }}>
      <div
        data-testid="overhang"
        style={{ position: 'absolute', top: 'calc(100% + 8px)', left: 0, width: 400, height: 40, background: 'var(--color-text)' }}
      />
    </div>
  );
}

/** True when the overhang is what the browser hits below the region, so nothing clips it there. */
function overhangShows(): boolean {
  const box = screen.getByTestId('overhang').getBoundingClientRect();
  const region = screen.getByTestId('region').getBoundingClientRect();
  return document.elementFromPoint(box.left + 380, region.bottom + 20) === screen.getByTestId('overhang');
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

function renderDisclosure(defaultOpen: boolean) {
  return render(
    <div style={{ width: 200 }}>
      <Disclosure label="Work" defaultOpen={defaultOpen} triggerTestId="trigger" regionTestId="region">
        <Overhang />
      </Disclosure>
    </div>,
  );
}

describe('Disclosure overflow', () => {
  it('lets the content of a region that starts open draw outside it', () => {
    renderDisclosure(true);
    expect(overhangShows()).toBe(true);
  });

  it('lets the content draw outside once the region has opened', async () => {
    renderDisclosure(false);
    screen.getByTestId('trigger').click();
    await settle();
    expect(overhangShows()).toBe(true);
  });

  it('clips the content again as soon as the region closes', async () => {
    renderDisclosure(true);
    screen.getByTestId('trigger').click();
    await settle();
    const region = screen.getByTestId('region').getBoundingClientRect();
    expect(region.height).toBe(0);
    expect(overhangShows()).toBe(false);
  });
});
