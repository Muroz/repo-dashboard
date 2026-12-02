// Pulls the Fetch on refresh help out of README.md so the build can bundle it
// into the renderer (ADR-0038 clauses 1 and 2). It takes the Markdown as a
// string and touches no file, so the build, Vitest and tests share it.

export const FETCH_HELP_HEADING = 'Set up git access before Fetch on refresh';

interface Heading {
  level: number;
  text: string;
}

const FENCE = /^[ \t]*(`{3,}|~{3,})/;

/** An ATX heading such as `### Title ###`, or null. Up to 3 leading spaces, as in CommonMark. */
function parseHeading(line: string): Heading | null {
  const match = /^ {0,3}(#{1,6})(?=[ \t]|$)(.*)$/.exec(line);
  if (!match) return null;
  const text = (match[2] ?? '')
    .trim()
    .replace(/(?:^|[ \t]+)#+$/, '')
    .trim();
  return { level: match[1]!.length, text };
}

/**
 * Returns the body under the heading whose text is exactly FETCH_HELP_HEADING,
 * up to the next heading of the same or a higher level, or the end of the file.
 * Leading and trailing blank lines are dropped; inner text is kept as written.
 *
 * Throws when no heading has that text or its body is blank, so the build
 * fails rather than shipping an empty help dialog.
 */
export function extractFetchHelpSection(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  // A `#` line inside a fenced code block, such as a shell comment, is not a heading.
  let fence: string | null = null;
  let level: number | null = null;
  const body: string[] = [];

  for (const line of lines) {
    const fenceMatch = FENCE.exec(line);
    if (fence !== null) {
      if (fenceMatch && fenceMatch[1]![0] === fence[0] && fenceMatch[1]!.length >= fence.length) fence = null;
      if (level !== null) body.push(line);
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch[1]!;
      if (level !== null) body.push(line);
      continue;
    }
    const heading = parseHeading(line);
    if (level === null) {
      if (heading?.text === FETCH_HELP_HEADING) level = heading.level;
      continue;
    }
    if (heading && heading.level <= level) break;
    body.push(line);
  }

  if (level === null) {
    throw new Error(`README.md has no heading with the exact text "${FETCH_HELP_HEADING}".`);
  }
  while (body.length > 0 && body[0]!.trim() === '') body.shift();
  while (body.length > 0 && body[body.length - 1]!.trim() === '') body.pop();
  if (body.length === 0) {
    throw new Error(`README.md has a "${FETCH_HELP_HEADING}" heading with an empty section under it.`);
  }
  return body.join('\n');
}
