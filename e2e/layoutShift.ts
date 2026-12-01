// What `layoutShift.spec.ts` records in the page and the rule it checks
// (ADR-0019 clause 8). The rule is a pure function,
// so `test/layoutShift.test.ts` can check them without the app.

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutSample {
  /** `refresh` once the test has clicked Refresh, `scan` before. */
  phase: 'scan' | 'refresh';
  /** The Refresh control's `aria-busy`. */
  busy: boolean;
  /** How many git-details skeletons the list shows. */
  loading: number;
  refresh: Box;
  /** Every list entry, top to bottom, by repo name. */
  entries: { name: string; box: Box }[];
}

const moved = (a: Box, b: Box, tolerance: number): boolean =>
  Math.abs(a.x - b.x) > tolerance ||
  Math.abs(a.y - b.y) > tolerance ||
  Math.abs(a.width - b.width) > tolerance ||
  Math.abs(a.height - b.height) > tolerance;

/**
 * Compares every sample with the first box seen, so a slow drift of many
 * small steps still counts, and returns the first shift of each element:
 * the Refresh control's box differs from its box in the first sample, or an
 * entry's box differs from its box when first seen. A sort move or a new
 * entry pushing others down counts like any other move.
 */
export function findLayoutShifts(samples: readonly LayoutSample[], tolerance = 0.5): string[] {
  const shifts: string[] = [];
  const reported = new Set<string>();
  const first = new Map<string, Box>();
  const check = (key: string, label: string, at: string, box: Box): void => {
    const was = first.get(key);
    if (was === undefined) {
      first.set(key, box);
    } else if (!reported.has(key) && moved(was, box, tolerance)) {
      reported.add(key);
      shifts.push(`${at}: ${label} moved from ${JSON.stringify(was)} to ${JSON.stringify(box)}`);
    }
  };
  samples.forEach((sample, i) => {
    const at = `sample ${i} (${sample.phase})`;
    check('refresh', 'Refresh', at, sample.refresh);
    for (const { name, box } of sample.entries) check(`entry ${name}`, name, at, box);
  });
  return shifts;
}

/**
 * Starts recording `LayoutSample`s into `window.__layoutSamples`. The spec
 * adds it as a string with `app.context().addInitScript`, so it runs before
 * the app's own scripts and sees the first entry render. It samples after every DOM change and on
 * every animation frame. Set `window.__layoutPhase` to `'refresh'` before
 * clicking Refresh.
 */
export function recordLayout(): void {
  type Recorder = Window & { __layoutSamples?: LayoutSample[]; __layoutPhase?: 'scan' | 'refresh' };
  const page = window as Recorder;
  const samples: LayoutSample[] = [];
  page.__layoutSamples = samples;
  const boxOf = (element: Element): Box => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  };
  const read = (): void => {
    const list = document.querySelector('ul[aria-label="Repositories"]');
    const refresh = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Refresh');
    if (list === null || refresh === undefined || list.children.length === 0) return;
    samples.push({
      phase: page.__layoutPhase ?? 'scan',
      busy: refresh.getAttribute('aria-busy') === 'true',
      loading: list.querySelectorAll('[role="status"][aria-label="Loading details"]').length,
      refresh: boxOf(refresh),
      entries: [...list.children].map((entry) => ({
        name: entry.querySelector('[data-testid="repo-name"]')?.textContent ?? '',
        box: boxOf(entry),
      })),
    });
  };
  // `document`, not `documentElement`: an init script runs before the parser
  // has created any element.
  new MutationObserver(read).observe(document, {
    attributes: true,
    characterData: true,
    childList: true,
    subtree: true,
  });
  const frame = (): void => {
    read();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
