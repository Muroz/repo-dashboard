// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  classifyListingTime,
  clickAndTimeScan,
  LIST_FAIL_MS,
  LIST_TARGET_MS,
} from '../e2e/clickAndTimeScan';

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

  // page.evaluate runs this function's source in the page, where module names don't exist.
  it('uses none of the listing-time names from its module', () => {
    const source = clickAndTimeScan.toString();
    for (const name of ['LIST_TARGET_MS', 'LIST_FAIL_MS', 'classifyListingTime']) {
      expect(source).not.toContain(name);
    }
  });
});

describe('classifyListingTime', () => {
  it('uses a 3000 ms target and a 4000 ms fail limit', () => {
    expect(LIST_TARGET_MS).toBe(3000);
    expect(LIST_FAIL_MS).toBe(4000);
  });

  it.each([
    [0, 'pass'],
    [3000, 'pass'],
    [3001, 'warn'],
    [4000, 'warn'],
    [4001, 'fail'],
  ] as const)('classifies %i ms as %s', (ms, verdict) => {
    expect(classifyListingTime(ms).verdict).toBe(verdict);
  });

  it('says the warning missed the ADR-0005 3-second target', () => {
    const r = classifyListingTime(3001);
    expect(r.verdict).toBe('warn');
    const message = r.verdict === 'warn' ? r.message : '';
    for (const part of ['3001', 'ADR-0005', '3-second target']) expect(message).toContain(part);
  });

  it('names the time and the limit in the failure', () => {
    const r = classifyListingTime(4001);
    expect(r.verdict).toBe('fail');
    const message = r.verdict === 'fail' ? r.message : '';
    for (const part of ['4001', '4000']) expect(message).toContain(part);
  });
});
