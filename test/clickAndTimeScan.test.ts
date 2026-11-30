// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { clickAndTimeScan } from '../e2e/clickAndTimeScan';

const later = (fn: () => void): void => void setTimeout(fn, 5);

/** Adds a Refresh button whose click runs `onClick`. */
function refreshButton(onClick: (button: HTMLButtonElement) => void): void {
  const button = document.createElement('button');
  button.textContent = 'Refresh';
  button.addEventListener('click', () => onClick(button));
  document.body.append(button);
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('clickAndTimeScan', () => {
  it.each<[string, (button: HTMLButtonElement) => void]>([
    [
      'sets and clears aria-busy before the observer runs',
      (b) => {
        b.setAttribute('aria-busy', 'true');
        b.setAttribute('aria-busy', 'false');
      },
    ],
    [
      'sets and removes aria-busy before the observer runs',
      (b) => {
        b.setAttribute('aria-busy', 'true');
        b.removeAttribute('aria-busy');
      },
    ],
    [
      'clears aria-busy in a later task',
      (b) => {
        b.setAttribute('aria-busy', 'true');
        later(() => b.setAttribute('aria-busy', 'false'));
      },
    ],
    [
      'sets and clears aria-busy in later tasks',
      (b) =>
        later(() => {
          b.setAttribute('aria-busy', 'true');
          later(() => b.setAttribute('aria-busy', 'false'));
        }),
    ],
  ])('resolves when the scan %s', async (_name, onClick) => {
    refreshButton(onClick);
    await expect(clickAndTimeScan(1000)).resolves.toBeGreaterThanOrEqual(0);
  });

  it.each<[string, (button: HTMLButtonElement) => void]>([
    ['never sets aria-busy', () => {}],
    ['only sets aria-busy to false', (b) => b.setAttribute('aria-busy', 'false')],
    ['never clears aria-busy', (b) => b.setAttribute('aria-busy', 'true')],
  ])('rejects after the timeout when the scan %s', async (_name, onClick) => {
    refreshButton(onClick);
    await expect(clickAndTimeScan(50)).rejects.toThrow('Refresh did not finish within 50 ms');
  });

  it('rejects when there is no Refresh button', async () => {
    await expect(clickAndTimeScan(50)).rejects.toThrow('no Refresh button');
  });
});
