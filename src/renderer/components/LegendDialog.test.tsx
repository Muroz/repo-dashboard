// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { glossary, TERMS } from '../glossary';
import { LegendDialog } from './LegendDialog';
import { TermLabel } from './TermLabel';

afterEach(cleanup);

function openLegend() {
  const button = screen.getByRole('button', { name: 'Legend' });
  act(() => button.focus());
  fireEvent.click(button);
  return { button, dialog: screen.getByRole('dialog', { name: 'Legend' }) };
}

const classes = (element: Element) => new Set(element.className.split(/\s+/).filter(Boolean));

describe('LegendDialog', () => {
  it('lists every term with its sample and explanation', () => {
    render(<LegendDialog />);
    expect(screen.queryByRole('dialog')).toBeNull();
    const { dialog } = openLegend();
    expect(dialog.getAttribute('aria-modal')).toBe('true');

    const entries = within(dialog).getAllByTestId('legend-entry');
    expect(entries).toHaveLength(TERMS.length);
    TERMS.forEach((term, index) => {
      const { label, sample, explanation } = glossary[term];
      const entry = within(entries[index]!);
      expect(entry.getByRole('term').textContent).toBe(label);
      expect(entry.getByTestId('legend-sample').textContent).toBe(sample);
      expect(entry.getByText(explanation)).toBeTruthy();
    });
  });

  it('styles each sample with the classes the card label uses', () => {
    render(
      <>
        <LegendDialog />
        {TERMS.map((term) => (
          <TermLabel key={term} term={term} testId={`card-${term}`}>
            {glossary[term].sample}
          </TermLabel>
        ))}
      </>,
    );
    const { dialog } = openLegend();
    const samples = within(dialog).getAllByTestId('legend-sample');
    TERMS.forEach((term, index) => {
      const sampleSpan = samples[index]!.firstElementChild!;
      const cardClasses = classes(screen.getByTestId(`card-${term}`));
      for (const name of classes(sampleSpan)) expect(cardClasses).toContain(name);
    });
    expect(classes(samples[TERMS.indexOf('detached')]!.firstElementChild!).size).toBeGreaterThan(0);
  });

  it('closes on Escape and returns focus to the Legend button', async () => {
    render(<LegendDialog />);
    const { button, dialog } = openLegend();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    // Radix moves focus back after the close finishes.
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it('closes with the Close button and returns focus to the Legend button', async () => {
    render(<LegendDialog />);
    const { button, dialog } = openLegend();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    // Radix moves focus back after the close finishes.
    await waitFor(() => expect(document.activeElement).toBe(button));
  });
});
