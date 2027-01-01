// Parses a plugin document's Markdown into plain blocks that DocumentView
// renders as React elements (ADR-0049 clause 4). The Markdown is hostile plugin
// output (clause 16), so the parser understands only headings, paragraphs,
// lists, fenced code, tables, bold, italics, inline code, block quotes, links
// and mermaid fences. Anything else, raw HTML included, stays as literal text. Images are
// dropped with their alt text, so a document never loads anything.
//
// The fence and list rules come from the Fetch on refresh help parser in
// `src/renderer/components/fetchHelpBlocks.ts`.

import { HEADING, isBlank, readFence, readList, startsBlock } from '../components/fetchHelpBlocks';

export type DocumentInline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'bold'; content: DocumentInline[] }
  | { type: 'italic'; content: DocumentInline[] }
  /** `href` is the URL exactly as the document wrote it; main checks it when the user clicks. */
  | { type: 'link'; href: string; content: DocumentInline[] };

export type DocumentBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; content: DocumentInline[] }
  | { type: 'paragraph'; content: DocumentInline[] }
  | { type: 'list'; ordered: boolean; items: DocumentBlock[][] }
  | { type: 'code'; text: string; language?: string }
  | { type: 'table'; header: DocumentInline[][]; rows: DocumentInline[][][] }
  | { type: 'quote'; blocks: DocumentBlock[] }
  | { type: 'mermaid'; source: string };

/**
 * How deep quotes and lists may nest. Deeper markers stay as paragraph text,
 * so a hostile document can't make the parser or React recurse without bound.
 */
export const MAX_NESTING = 8;

const QUOTE = /^ {0,3}> ?/;
const DELIMITER_CELL = /^:?-+:?$/;

// A code span, an image, a link, bold or italic, whichever comes first. A link
// label holds no brackets, so `[![alt](img)](url)` never becomes a link.
//
// Like CommonMark, but stricter: `_` and `__` never open or close inside a word
// or a path, so `snake_case` and `src/main/__tests__/` stay text. A run opens
// only at the start, after whitespace or after `( [ " '`, and closes only at
// the end, before whitespace or before `. , ; : ! ? ) ] " '`. Any other
// punctuation next to a run, such as `-` or `/`, keeps it as text. Whitespace
// just inside a run, even behind more underscores as in `__ a __`, keeps it as
// text too. A run that finds no partner stays in the surrounding text. `*` and
// `**` keep their own rules.
//
// A code span, as in CommonMark, opens at a whole run of N backticks and closes
// at the next run of exactly N, so ``a`b`` holds a`b. The lookarounds stop
// a match from starting or ending inside a longer run. A run with no partner
// stays text, and the scan goes on after it.
const CODE_SPAN = String.raw`(?<!\x60)(\x60+)(?!\x60)([\s\S]*?)(?<!\x60)\1(?!\x60)`;
const UNDERSCORE_OPEN = String.raw`(?<=^|[\s(\["'])`;
const UNDERSCORE_CLOSE = String.raw`(?=$|[\s.,;:!?)\]"'])`;
const UNDERSCORE_BODY = String.raw`(?!_*\s)(\S(?:.*?\S)?)(?<!\s_*)`;
const INLINE = new RegExp(
  [
    CODE_SPAN,
    String.raw`!\[[^\]]*\]\([^)]*\)`,
    String.raw`\[([^[\]]*)\]\(([^)]*)\)`,
    String.raw`\*\*(.+?)\*\*`,
    `${UNDERSCORE_OPEN}__${UNDERSCORE_BODY}__${UNDERSCORE_CLOSE}`,
    String.raw`\*(\S(?:.*?\S)?)\*`,
    `${UNDERSCORE_OPEN}_${UNDERSCORE_BODY}_${UNDERSCORE_CLOSE}`,
  ].join('|'),
  'gu',
);

function pushText(out: DocumentInline[], text: string): void {
  if (text === '') return;
  const last = out[out.length - 1];
  if (last?.type === 'text') last.text += text;
  else out.push({ type: 'text', text });
}

/**
 * A code span's text as CommonMark reads it: line endings become spaces, and
 * one space comes off each end when both ends hold one and the text is not all
 * spaces. The padding lets a span start or end with a backtick: `` ` `` holds
 * one backtick.
 */
function codeSpanText(raw: string): string {
  const text = raw.replace(/\r\n|\r|\n/g, ' ');
  const padded = text.length >= 2 && text.startsWith(' ') && text.endsWith(' ') && text.trim() !== '';
  return padded ? text.slice(1, -1) : text;
}

export function parseDocumentInlines(text: string): DocumentInline[] {
  const out: DocumentInline[] = [];
  let index = 0;
  for (const match of text.matchAll(INLINE)) {
    pushText(out, text.slice(index, match.index));
    index = match.index + match[0].length;
    const [, ticks, code, label, target, bold1, bold2, italic1, italic2] = match;
    if (ticks !== undefined) {
      out.push({ type: 'code', text: codeSpanText(code!) });
    } else if (label !== undefined) {
      const content = parseDocumentInlines(label);
      const href = target!.trim().split(/\s+/)[0]!;
      // With no URL the label is plain text; with no label there is nothing to click.
      if (href === '') for (const part of content) pushInline(out, part);
      else if (content.length > 0) out.push({ type: 'link', href, content });
    } else if (bold1 !== undefined || bold2 !== undefined) {
      out.push({ type: 'bold', content: parseDocumentInlines((bold1 ?? bold2)!) });
    } else if (italic1 !== undefined || italic2 !== undefined) {
      out.push({ type: 'italic', content: parseDocumentInlines((italic1 ?? italic2)!) });
    }
    // An image adds nothing.
  }
  pushText(out, text.slice(index));
  return out;
}

function pushInline(out: DocumentInline[], part: DocumentInline): void {
  if (part.type === 'text') pushText(out, part.text);
  else out.push(part);
}

/** The cells of a table row, with outer pipes removed and `\|` read as a pipe. */
function tableCells(line: string): string[] {
  let row = line.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1);
  return row.split(/(?<!\\)\|/).map((cell) => cell.replace(/\\\|/g, '|').trim());
}

/** The header cells when `lines[start]` and the next line open a table, or null. */
function tableHeader(lines: readonly string[], start: number): string[] | null {
  const head = lines[start]!;
  const delimiter = lines[start + 1];
  // Without a pipe in the header, `Title` over `---` would be a one-column table.
  if (!head.includes('|') || delimiter === undefined) return null;
  const header = tableCells(head);
  const cells = tableCells(delimiter);
  if (cells.length !== header.length || !cells.every((cell) => DELIMITER_CELL.test(cell))) return null;
  return header;
}

function startsDocumentBlock(line: string): boolean {
  return startsBlock(line) || QUOTE.test(line);
}

function parseBlocks(lines: readonly string[], depth: number): DocumentBlock[] {
  const nests = depth < MAX_NESTING;
  // Past the nesting limit, quote and list markers are paragraph text.
  const endsParagraph = nests ? startsDocumentBlock : (line: string) => HEADING.test(line) || readFence([line], 0) !== null;
  const blocks: DocumentBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (isBlank(line)) {
      i++;
      continue;
    }

    const fence = readFence(lines, i);
    if (fence) {
      const language = fence.info.split(/\s+/)[0]!;
      if (language.toLowerCase() === 'mermaid') blocks.push({ type: 'mermaid', source: fence.body });
      else if (language === '') blocks.push({ type: 'code', text: fence.body });
      else blocks.push({ type: 'code', text: fence.body, language });
      i = fence.next;
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const level = heading[1]!.length as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({ type: 'heading', level, content: parseDocumentInlines(heading[2]!) });
      i++;
      continue;
    }

    if (nests && QUOTE.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i]!)) {
        quoted.push(lines[i]!.replace(QUOTE, ''));
        i++;
      }
      blocks.push({ type: 'quote', blocks: parseBlocks(quoted, depth + 1) });
      continue;
    }

    const list = nests ? readList(lines, i, startsDocumentBlock) : null;
    if (list) {
      const items = list.items.map((item) => parseBlocks(item, depth + 1));
      blocks.push({ type: 'list', ordered: list.numbered, items });
      i = list.next;
      continue;
    }

    const header = tableHeader(lines, i);
    if (header) {
      const rows: DocumentInline[][][] = [];
      i += 2;
      while (i < lines.length && !isBlank(lines[i]!) && !startsDocumentBlock(lines[i]!)) {
        const cells = tableCells(lines[i]!);
        // Each row has exactly the header's cell count: extra cells go, missing ones are empty.
        rows.push(header.map((_, column) => parseDocumentInlines(cells[column] ?? '')));
        i++;
      }
      blocks.push({ type: 'table', header: header.map(parseDocumentInlines), rows });
      continue;
    }

    const paragraph: string[] = [line.trim()];
    i++;
    while (i < lines.length && !isBlank(lines[i]!) && !endsParagraph(lines[i]!)) {
      paragraph.push(lines[i]!.trim());
      i++;
    }
    const content = parseDocumentInlines(paragraph.join(' '));
    // A paragraph that held only an image leaves nothing to show.
    if (content.length > 0) blocks.push({ type: 'paragraph', content });
  }
  return blocks;
}

/** The blocks of a plugin document's Markdown. */
export function parseDocumentBlocks(markdown: string): DocumentBlock[] {
  return parseBlocks(markdown.replace(/\t/g, '    ').split(/\r?\n/), 0);
}
