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
