/** The 100-repo listing target. Missing it triggers ADR-0005 clause 2 (ADR-0050 clause 2). */
export const LIST_TARGET_MS = 3000;

/** The e2e check fails only above this, before and after the scanner upgrade (ADR-0050 clause 1). */
export const LIST_FAIL_MS = 4000;

export type ListingVerdict =
  | { verdict: 'pass' }
  | { verdict: 'warn'; message: string }
  | { verdict: 'fail'; message: string };

/**
 * Classifies a measured listing time: `pass` at or under `LIST_TARGET_MS`,
 * `warn` up to `LIST_FAIL_MS`, and `fail` above it (ADR-0050).
 */
export function classifyListingTime(ms: number): ListingVerdict {
  if (ms <= LIST_TARGET_MS) return { verdict: 'pass' };
  if (ms <= LIST_FAIL_MS) {
    return {
      verdict: 'warn',
      message: `Listing took ${ms} ms: missed the 3-second target (${LIST_TARGET_MS} ms) that triggers ADR-0005 clause 2`,
    };
  }
  return { verdict: 'fail', message: `Listing took ${ms} ms, over the ${LIST_FAIL_MS} ms limit` };
}

/**
 * Clicks Refresh and resolves with the milliseconds until the scan ends, or
 * rejects after `timeoutMs`. It watches `aria-busy` in the page, because a
 * quick scan can start and finish between two polls from the test.
 *
 * The spec passes this function to `page.evaluate`, which runs its source in
 * the page. So it must not use anything from its module scope.
 */
export function clickAndTimeScan(timeoutMs: number): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const button = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Refresh',
    );
    if (button === undefined) {
      reject(new Error('no Refresh button'));
      return;
    }
    const busy = (): boolean => button.getAttribute('aria-busy') === 'true';
    let started = false;
    const start = performance.now();
    const timer = setTimeout(() => {
      observer.disconnect();
      reject(new Error(`Refresh did not finish within ${timeoutMs} ms`));
    }, timeoutMs);
    // A fast scan can set and clear aria-busy before this callback runs, so
    // each record's old value counts as well as the current one.
    const observer = new MutationObserver((records) => {
      if (busy() || records.some((record) => record.oldValue === 'true')) started = true;
      if (started && !busy()) {
        clearTimeout(timer);
        observer.disconnect();
        resolve(performance.now() - start);
      }
    });
    observer.observe(button, { attributes: true, attributeFilter: ['aria-busy'], attributeOldValue: true });
    button.click();
  });
}
