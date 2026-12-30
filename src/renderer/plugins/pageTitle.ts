// The breadcrumb title of a page opened with input (ADR-0069 clause 3). The
// primitives are hostile plugin output (ADR-0049 clause 16), so this reads
// each primitive field it uses with a runtime type check and returns plain
// text. The breadcrumb must render the title as a React text child (ADR-0069
// clause 4), so this never escapes or decodes anything: a heading's Markdown
// and HTML characters come back exactly as the document wrote them.

import { HEADING } from '../components/fetchHelpBlocks';
import { parseDocumentBlocks, parseDocumentInlines } from './documentBlocks';

const SEPARATOR = ' · ';

// A private-use character, so a marker can't clash with a heading's own text.
const MARKER = '';

/**
 * The raw text of the document's first top-level heading, after its `#`
 * marker, or '' when it has none or when its text holds nothing to show,
 * such as only an image.
 *
 * The parser decides which line is that heading, so a `#` line inside a code
 * block, quote or list never counts. Each heading line's text is swapped for
 * a marker holding its line number before parsing. That keeps every line's
 * kind, so the parse finds the same first heading, and the marker leads back
 * to the line's raw text.
 */
function headingText(markdown: string): string {
  // Split the way `parseDocumentBlocks` does, so line numbers match.
  const lines = markdown.replace(/\t/g, '    ').split(/\r?\n/);
  const tagged = lines.map((line, index) =>
    HEADING.test(line) ? `${/^ *#+/.exec(line)![0]} ${MARKER}${index}${MARKER}` : line,
  );
  const heading = parseDocumentBlocks(tagged.join('\n')).find((block) => block.type === 'heading');
  const tag = heading?.content[0];
  if (tag?.type !== 'text') return '';
  const raw = HEADING.exec(lines[Number(tag.text.slice(1, -1))] ?? '')?.[2]?.trim() ?? '';
  return parseDocumentInlines(raw).length === 0 ? '' : raw;
}

/** The title the first primitive gives, or '' when it gives none. */
function primitiveTitle(first: unknown): string {
  if (typeof first !== 'object' || first === null) return '';
  const { type, markdown, label } = first as { type?: unknown; markdown?: unknown; label?: unknown };
  if (type === 'document' && typeof markdown === 'string') return headingText(markdown);
  if (type === 'badge' && typeof label === 'string') return label;
  return '';
}

/**
 * The title of a page opened with input: the first primitive's heading when
 * it is a document with one, its label when it is a badge, and otherwise the
 * input's values joined with ' · ' in the input's key order.
 */
export function pageTitle(primitives: readonly unknown[], input: Readonly<Record<string, string>>): string {
  const title = primitiveTitle(primitives[0]);
  if (title !== '') return title;
  return Object.keys(input)
    .map((key) => input[key])
    .join(SEPARATOR);
}
