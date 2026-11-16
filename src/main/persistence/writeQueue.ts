/**
 * Runs writes one at a time in call order. Each save renames its own temp
 * file, so two overlapping saves could otherwise finish out of order and
 * leave the older data on disk.
 */
export function createWriteQueue(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return (task) => {
    const run = tail.then(task);
    // A failed write must not block the ones after it.
    tail = run.catch(() => undefined);
    return run;
  };
}
