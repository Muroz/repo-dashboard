// Turns the bundled Fetch on refresh help, a README.md section, into plain
// blocks that FetchHelpDialog renders as React elements. It understands only
// the Markdown that section uses. Images are dropped and links become text, so
// the dialog never loads anything or navigates anywhere (ADR-0038 clause 8).
// The Markdown is app code, not repo data (ADR-0038 clause 9).

export type FetchHelpInline = { kind: 'text'; text: string } | { kind: 'code'; text: string };

export type FetchHelpBlock =
  | { kind: 'heading'; level: 3 | 4 | 5 | 6; content: FetchHelpInline[] }
  | { kind: 'paragraph'; content: FetchHelpInline[] }
  | { kind: 'bulletList'; items: FetchHelpBlock[][] }
  | { kind: 'numberedList'; items: FetchHelpBlock[][] }
  | { kind: 'code'; text: string };

const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const FENCE = /^( *)(`{3,}|~{3,})/;
const BULLET = /^( *)([-*+])( +)(?=\S)/;
const NUMBERED = /^( *)(\d{1,9}[.)])( +)(?=\S)/;

// A code span, an image or a link, whichever comes first.
const INLINE = /(`+)([\s\S]*?)\1|!\[[^\]]*\]\([^)]*\)|\[([^\]]*)\]\(([^)]*)\)/g;

function indentOf(line: string): number {
  return /^ */.exec(line)![0].length;
}

function isBlank(line: string): boolean {
  return line.trim() === '';
}

/** Strips bold and italic markers. Single underscores stay, as in `id_ed25519`. */
function plainText(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/\*(\S(?:.*?\S)?)\*/g, '$1');
}

function pushText(out: FetchHelpInline[], text: string): void {
  if (text === '') return;
  const last = out[out.length - 1];
  if (last?.kind === 'text') last.text += text;
  else out.push({ kind: 'text', text });
}

export function toFetchHelpInlines(text: string): FetchHelpInline[] {
  const out: FetchHelpInline[] = [];
  let index = 0;
  for (const match of text.matchAll(INLINE)) {
    pushText(out, plainText(text.slice(index, match.index)));
    index = match.index + match[0].length;
    if (match[1] !== undefined) {
      out.push({ kind: 'code', text: match[2]!.trim() === '' ? match[2]! : match[2]!.trim() });
    } else if (match[3] !== undefined) {
      for (const part of toFetchHelpInlines(match[3])) {
        if (part.kind === 'code') out.push(part);
        else pushText(out, part.text);
      }
      const url = (match[4] ?? '').trim().split(/\s+/)[0] ?? '';
      if (url !== '') pushText(out, ` (${url})`);
    }
    // An image adds nothing.
  }
  pushText(out, plainText(text.slice(index)));
  return out;
}

interface ListMarker {
  numbered: boolean;
  indent: number;
  /** Columns from the line start to the item's text. */
  contentIndent: number;
}

function listMarker(line: string): ListMarker | null {
  const match = BULLET.exec(line) ?? NUMBERED.exec(line);
  if (!match) return null;
  return {
    numbered: /\d/.test(match[2]!),
    indent: match[1]!.length,
    contentIndent: match[0].length,
  };
}

/** Removes up to `count` leading spaces. */
function dedent(line: string, count: number): string {
  return line.slice(Math.min(count, indentOf(line)));
}

function startsBlock(line: string): boolean {
  return HEADING.test(line) || FENCE.test(line) || listMarker(line) !== null;
}

function parseBlocks(lines: readonly string[]): FetchHelpBlock[] {
  const blocks: FetchHelpBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (isBlank(line)) {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const indent = fence[1]!.length;
      const marker = fence[2]!;
      const body: string[] = [];
      i++;
      while (i < lines.length) {
        const close = FENCE.exec(lines[i]!);
        if (close && close[2]![0] === marker[0] && close[2]!.length >= marker.length && lines[i]!.trim() === close[2]) {
          i++;
          break;
        }
        body.push(dedent(lines[i]!, indent));
        i++;
      }
      blocks.push({ kind: 'code', text: body.join('\n') });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const level = Math.min(6, Math.max(3, heading[1]!.length)) as 3 | 4 | 5 | 6;
      blocks.push({ kind: 'heading', level, content: toFetchHelpInlines(heading[2]!) });
      i++;
      continue;
    }

    const first = listMarker(line);
    if (first) {
      const items: FetchHelpBlock[][] = [];
      while (i < lines.length) {
        const marker = listMarker(lines[i]!);
        if (!marker || marker.numbered !== first.numbered || marker.indent !== first.indent) break;
        const itemLines = [lines[i]!.slice(marker.contentIndent)];
        i++;
        // The item runs on through blank lines and lines indented to its text.
        while (i < lines.length) {
          const next = lines[i]!;
          if (isBlank(next)) {
            itemLines.push('');
            i++;
            continue;
          }
          if (indentOf(next) >= marker.contentIndent) {
            itemLines.push(dedent(next, marker.contentIndent));
            i++;
            continue;
          }
          // A lazy continuation line of the item's first paragraph.
          if (!isBlank(itemLines[itemLines.length - 1]!) && !startsBlock(next)) {
            itemLines.push(next.trimStart());
            i++;
            continue;
          }
          break;
        }
        items.push(parseBlocks(itemLines));
      }
      blocks.push({ kind: first.numbered ? 'numberedList' : 'bulletList', items });
      continue;
    }

    const paragraph: string[] = [line.trim()];
    i++;
    while (i < lines.length && !isBlank(lines[i]!) && !startsBlock(lines[i]!)) {
      paragraph.push(lines[i]!.trim());
      i++;
    }
    const content = toFetchHelpInlines(paragraph.join(' '));
    // A paragraph that held only an image leaves nothing to show.
    if (content.length > 0) blocks.push({ kind: 'paragraph', content });
  }
  return blocks;
}

/**
 * The blocks of `markdown`: headings (levels below 3 move down to 3, since the
 * dialog title is the section's own heading), paragraphs, bullet and numbered
 * lists, and fenced code. Inline code stays code; images vanish and a link
 * `[label](url)` reads `label (url)`.
 */
export function toFetchHelpBlocks(markdown: string): FetchHelpBlock[] {
  return parseBlocks(markdown.replace(/\t/g, '    ').split(/\r?\n/));
}
