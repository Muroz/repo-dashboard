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
  /** How many toggles the type filter shows. */
  typeToggles: number;
  refresh: Box;
  /** The app header's box, or `null` before it renders. */
  header: Box | null;
  /** Whether the header's Views nav holds a Jobs button. */
  jobsNav: boolean;
  /**
   * Every list entry, top to bottom, by repo name, then every group section
   * header as `section <id>`, then every fetch error as `fetch error <repo>`,
   * then every count slot that holds something as `host counts <repo>`.
   */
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
 * Returns a message for the first sample whose header lacks the Jobs entry,
 * and for the first whose header height differs by more than `tolerance` from
 * the first sample that has a header (ADR-0022 clause 1, ADR-0064 clause 1).
 */
export function findHeaderChanges(samples: readonly LayoutSample[], tolerance = 0.5): string[] {
  const changes: string[] = [];
  const missing = samples.findIndex((sample) => sample.header === null || !sample.jobsNav);
  if (missing !== -1) changes.push(`sample ${missing}: no header with a Jobs entry`);
  const first = samples.find((sample) => sample.header !== null)?.header;
  if (first === undefined || first === null) return changes;
  const resized = samples.findIndex(
    (sample) => sample.header !== null && Math.abs(sample.header.height - first.height) > tolerance,
  );
  if (resized !== -1) {
    changes.push(`sample ${resized}: header height changed from ${first.height} to ${samples[resized]!.header!.height}`);
  }
  return changes;
}

export interface ToggleSample {
  /** The Refresh control's `aria-busy`, which is true from scan start until scan end. */
  busy: boolean;
  /** Every type toggle, left to right, by type. */
  toggles: { type: string; box: Box }[];
}

/**
 * Compares each sample with `before`, the toggles as the last scan left them,
 * and returns the first change: a toggle added, removed or reordered, or a box
 * that moved or resized (ADR-0041 clause 6). Pass only the samples taken while
 * a scan runs.
 */
export function findToggleChanges(
  before: ToggleSample,
  during: readonly ToggleSample[],
  tolerance = 0.5,
): string[] {
  const types = (sample: ToggleSample): string => sample.toggles.map((toggle) => toggle.type).join(',');
  for (const [i, sample] of during.entries()) {
    if (types(sample) !== types(before)) {
      return [`sample ${i}: toggles changed from [${types(before)}] to [${types(sample)}]`];
    }
    const shifted = sample.toggles.find((toggle, j) => moved(before.toggles[j]!.box, toggle.box, tolerance));
    if (shifted !== undefined) return [`sample ${i}: ${shifted.type} moved to ${JSON.stringify(shifted.box)}`];
  }
  return [];
}

/**
 * Starts recording `ToggleSample`s into `window.__toggleSamples`, one now and
 * one after every DOM change and on every animation frame. The spec runs it
 * in the page as a string, like `recordLayout`.
 */
export function recordTypeToggles(): void {
  const page = window as Window & { __toggleSamples?: ToggleSample[] };
  const samples: ToggleSample[] = [];
  page.__toggleSamples = samples;
  const read = (): void => {
    const refresh = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Refresh');
    samples.push({
      busy: refresh?.getAttribute('aria-busy') === 'true',
      toggles: [...document.querySelectorAll('[data-testid^="type-toggle-"]')].map((toggle) => {
        const { x, y, width, height } = toggle.getBoundingClientRect();
        return { type: toggle.getAttribute('data-testid')!.slice('type-toggle-'.length), box: { x, y, width, height } };
      }),
    });
  };
  read();
  new MutationObserver(read).observe(document, { attributes: true, characterData: true, childList: true, subtree: true });
  const frame = (): void => {
    read();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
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
  const repoOf = (element: Element): string =>
    element.closest('[data-testid="repo-entry"]')?.querySelector('[data-testid="repo-name"]')?.textContent ?? '';
  const read = (): void => {
    const list = document.querySelector('ul[aria-label="Repositories"]');
    const refresh = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Refresh');
    if (list === null || refresh === undefined) return;
    const cards = [...list.querySelectorAll('[data-testid="repo-entry"]')];
    if (cards.length === 0) return;
    const headers = [...list.querySelectorAll('[data-testid="repo-section"]')].map((section) => ({
      name: `section ${section.getAttribute('data-section-id') ?? ''}`,
      box: boxOf(section.querySelector('button[aria-expanded]') ?? section),
    }));
    const header = document.querySelector('main > header');
    const views = header?.querySelector('nav[aria-label="Views"]');
    samples.push({
      phase: page.__layoutPhase ?? 'scan',
      busy: refresh.getAttribute('aria-busy') === 'true',
      loading: list.querySelectorAll('[role="status"][aria-label="Loading details"]').length,
      typeToggles: document.querySelectorAll('[data-testid^="type-toggle-"]').length,
      refresh: boxOf(refresh),
      header: header === null ? null : boxOf(header),
      jobsNav: [...(views?.querySelectorAll('button') ?? [])].some((button) => button.textContent?.trim() === 'Jobs'),
      entries: [
        ...cards.map((entry) => ({
          name: entry.querySelector('[data-testid="repo-name"]')?.textContent ?? '',
          box: boxOf(entry),
        })),
        ...headers,
        ...[...list.querySelectorAll('[data-testid="fetch-error-box"]')].map((error) => ({
          name: `fetch error ${repoOf(error)}`,
          box: boxOf(error),
        })),
        ...[...list.querySelectorAll('[data-testid="host-counts"]:not(:empty)')].map((slot) => ({
          name: `host counts ${repoOf(slot)}`,
          box: boxOf(slot),
        })),
      ],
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
