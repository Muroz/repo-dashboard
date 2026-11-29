const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MONTH = 30 * DAY;
const YEAR = 365 * DAY;

const plural = (count: number, unit: string): string =>
  `${count} ${unit}${count === 1 ? '' : 's'} ago`;

/**
 * Describes how long before `now()` the date was, such as `3 days ago`. Past
 * a month the wording turns vague, since a commit's exact age matters less
 * then. A date in the future, as from a skewed clock, reads `just now`.
 * Returns `null` for a string that does not parse as a date.
 */
export function formatRelative(isoDate: string, now: () => Date): string | null {
  const then = Date.parse(isoDate);
  if (Number.isNaN(then)) return null;
  const elapsed = now().getTime() - then;
  if (elapsed < MINUTE) return 'just now';
  if (elapsed < HOUR) return plural(Math.floor(elapsed / MINUTE), 'minute');
  if (elapsed < DAY) return plural(Math.floor(elapsed / HOUR), 'hour');
  if (elapsed < MONTH) return plural(Math.floor(elapsed / DAY), 'day');
  if (elapsed < YEAR) return 'months ago';
  return 'years ago';
}
