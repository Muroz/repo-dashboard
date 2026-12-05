// Fails when package.json or src/ references an auto-updater, crash reporter,
// telemetry or analytics package, which ADR-0002 bars, or an icon package,
// which ADR-0034 clause 3 bars because the icons are vendored inline SVG. It
// also fails when package.json lists a Markdown parser, which ADR-0049 clause 5
// bars because plugin documents go through the app's own restricted parser.

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const FORBIDDEN_PACKAGE = /^(?:electron-updater|@sentry\/.+|lucide-react|react-icons|@fortawesome\/.+)$/;

// No fixed list can name every analytics package, so also match the words
// such packages put in their names. A false positive costs an entry in
// ALLOWED_PACKAGES; a miss would break ADR-0002.
const ANALYTICS_WORD = /analytic|telemetry|tracking|tracker|crash-?report/;

// Vendor names. The check compares them with whole parts of a package name,
// so `heap` flags `@heap/heap-js` but not `heapdump`.
const ANALYTICS_VENDORS = new Set([
  'amplitude',
  'appcenter',
  'bugsnag',
  'countly',
  'datadog',
  'fullstory',
  'gtag',
  'heap',
  'hotjar',
  'logrocket',
  'matomo',
  'mixpanel',
  'mparticle',
  'newrelic',
  'piwik',
  'plausible',
  'posthog',
  'raygun',
  'rollbar',
  'rudderstack',
  'segment',
  'sentry',
  'snowplow',
  'statsig',
  'umami',
]);

// Icon sets put these words in their names, for example `@tabler/icons-react`
// or `react-feather`. Only package.json names are checked against it: source
// strings such as `'refresh-icon'` would match too.
const ICON_FAMILY = /(?:^|[/@-])(?:icons?|lucide|heroicons|octicons|fontawesome|font-awesome|feather|iconify)(?:$|[/-])/;

// Anchored at both ends, so the editor's `tiptap-markdown` stays allowed.
const MARKDOWN_PACKAGE = /^(?:marked|markdown-it|react-markdown|showdown|commonmark|remark(?:-.*)?|micromark(?:-.*)?)$/;

// Packages that match the patterns above but send nothing or draw no icons.
const ALLOWED_PACKAGES = new Set<string>();

const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
  'bundleDependencies',
  'bundledDependencies',
];

// Electron's built-in crash reporter and auto-updater need no package, so
// look for the API calls too.
const FORBIDDEN_CODE = [
  { pattern: /crashReporter\s*\.\s*start/, label: 'crashReporter.start' },
  { pattern: /\bautoUpdater\b/, label: 'autoUpdater' },
];

const QUOTED_STRING = /(['"`])([^'"`\s]+)\1/g;

export interface Source {
  file: string;
  text: string;
}

function packageName(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? '');
}

export function isForbiddenPackage(name: string): boolean {
  if (ALLOWED_PACKAGES.has(name)) return false;
  const lower = name.toLowerCase();
  return (
    FORBIDDEN_PACKAGE.test(lower) ||
    ANALYTICS_WORD.test(lower) ||
    lower.split(/[@/._-]+/).some((part) => ANALYTICS_VENDORS.has(part))
  );
}

export function isForbiddenDependency(name: string): boolean {
  if (isForbiddenPackage(name)) return true;
  if (ALLOWED_PACKAGES.has(name)) return false;
  const lower = name.toLowerCase();
  return ICON_FAMILY.test(lower) || MARKDOWN_PACKAGE.test(lower);
}

/** Returns one message per violation. */
export function findForbidden(packageJson: Record<string, unknown>, sources: Source[]): string[] {
  const problems: string[] = [];

  for (const field of DEPENDENCY_FIELDS) {
    const deps = packageJson[field];
    const names = Array.isArray(deps) ? deps : Object.keys(deps ?? {});
    for (const name of names) {
      if (isForbiddenDependency(String(name))) {
        problems.push(`package.json ${field}: ${name}`);
      }
    }
  }

  for (const { file, text } of sources) {
    for (const match of text.matchAll(QUOTED_STRING)) {
      const name = packageName(match[2] ?? '');
      if (isForbiddenPackage(name)) problems.push(`${file}: references ${name}`);
    }
    for (const { pattern, label } of FORBIDDEN_CODE) {
      if (pattern.test(text)) problems.push(`${file}: references ${label}`);
    }
  }

  return problems;
}

async function readSources(dir: string): Promise<Source[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map(async (entry) => {
        const file = path.join(entry.parentPath, entry.name);
        return { file, text: await readFile(file, 'utf8') };
      }),
  );
}

async function main(): Promise<void> {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  process.chdir(root);
  const packageJson = JSON.parse(await readFile('package.json', 'utf8')) as Record<
    string,
    unknown
  >;
  const problems = findForbidden(packageJson, await readSources('src'));
  if (problems.length > 0) {
    console.error('Forbidden dependencies or APIs found (see ADR-0002, ADR-0034 and ADR-0049):');
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }
  console.log('lint:deps: no forbidden dependencies or APIs.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
