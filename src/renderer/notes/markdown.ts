import { allowedExternalUrl } from '../../shared/externalUrl';

/** True for an absolute http, https or mailto URL, the only links a note may open. */
export function isAllowedExternalUrl(href: unknown): boolean {
  return allowedExternalUrl(href) !== null;
}

// Characters a Markdown backslash can escape (CommonMark: any ASCII punctuation).
const ESCAPE = /\\([!-/:-@[-`{-~])/g;
// Stand-ins from the Private Use Area, so an escaped `*` is not read as emphasis.
const HIDDEN_BASE = 0xe000;
const HIDDEN = /[-]/g;

const FENCE = /^\s*(```|~~~)/;
const BLOCK_PREFIX = /^\s*(?:>\s*)*(?:#{1,6}(?:\s+|$)|[-*+]\s+|\d+[.)]\s+)?(?:\[[ xX]\]\s+)?/;
const THEMATIC_BREAK = /^\s*([-*_])(?:\s*\1){2,}\s*$/;

const ENTITIES: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&#39;': "'" };

function stripInline(line: string): string {
  return (
    line
      .replace(ESCAPE, (_match, char: string) => String.fromCharCode(HIDDEN_BASE + char.charCodeAt(0)))
      // An image keeps its alt text, a link its label.
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<((?:https?|mailto):[^>\s]+)>/g, '$1')
      .replace(/`+/g, '')
      .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
      // Single `*` or `_` only around a word, so `snake_case` keeps its underscore.
      .replace(/(^|[^\w*])([*_])(\S(?:.*?\S)?)\2(?![\w*])/g, '$1$3')
      .replace(/&(?:lt|gt|amp|quot|#39);/g, (entity) => ENTITIES[entity] ?? entity)
      .replace(HIDDEN, (char) => String.fromCharCode(char.charCodeAt(0) - HIDDEN_BASE))
      .trim()
  );
}

/**
 * The first line of a Markdown note that has visible text, with the Markdown
 * syntax removed. Fence lines and thematic breaks have no text, so it skips
 * them. Returns `''` for a blank note.
 */
export function toPlainFirstLine(markdown: string): string {
  for (const line of markdown.split(/\r?\n/)) {
    if (line.trim() === '' || FENCE.test(line) || THEMATIC_BREAK.test(line)) continue;
    const plain = stripInline(line.replace(BLOCK_PREFIX, ''));
    if (plain !== '') return plain;
  }
  return '';
}
