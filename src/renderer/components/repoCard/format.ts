// Pure display helpers for the repo card. They take every input as an
// argument, so the renderer needs no `os` module or IPC call to use them.

/** Shows `homeDir` as `~`, matching only on a whole path segment. */
export function abbreviateHome(p: string, homeDir: string): string {
  const home = homeDir.replace(/\/+$/, '');
  if (home === '') return p;
  if (p === home) return '~';
  return p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p;
}

/**
 * Recovers the home folder from an entry's `path` and the `displayPath` the
 * main process built from it. Returns `null` when the path is outside home,
 * because then `displayPath` carries no trace of it.
 */
export function homeDirFromDisplayPath(p: string, displayPath: string): string | null {
  if (displayPath === '~') return p;
  if (!displayPath.startsWith('~/')) return null;
  const rest = displayPath.slice(1);
  return p.endsWith(rest) && p.length > rest.length ? p.slice(0, p.length - rest.length) : null;
}

const UNITS: readonly [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 24 * 60 * 60],
  ['month', 30 * 24 * 60 * 60],
  ['week', 7 * 24 * 60 * 60],
  ['day', 24 * 60 * 60],
  ['hour', 60 * 60],
  ['minute', 60],
];

const relativeFormat = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

/** Returns text such as `3 days ago`. An unparseable date comes back unchanged. */
export function formatRelative(date: string, now: Date): string {
  const time = Date.parse(date);
  if (Number.isNaN(time)) return date;
  const seconds = Math.round((time - now.getTime()) / 1000);
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) < size) continue;
    const count = Math.trunc(seconds / size);
    // Twelve 30-day months come to 360 days, short of the 365-day year, so
    // ages of 360 to 364 days would otherwise read `12 months ago`.
    if (unit === 'month' && Math.abs(count) >= 12) return relativeFormat.format(Math.sign(count), 'year');
    return relativeFormat.format(count, unit);
  }
  return 'just now';
}
