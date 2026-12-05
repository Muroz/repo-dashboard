// A plugin's unified diff, one styled row per line. The diff and title are
// hostile plugin output (ADR-0049 clause 16), so each line renders only as a
// text child. The kind goes in `data-line-kind` only after `diffLineKinds` has
// picked it from a fixed set.

import * as stylex from '@stylexjs/stylex';
import { codeFrameStyles } from './codeFrame';

export type DiffLineKind = 'header' | 'hunk' | 'added' | 'removed' | 'context';

/**
 * The kind of a diff line outside a hunk body. `+++` and `---` are checked
 * before `+` and `-`, so a file header never counts as an added or removed line.
 */
export function diffLineKind(line: string): DiffLineKind {
  if (line.startsWith('+++') || line.startsWith('---')) return 'header';
  if (line.startsWith('@@')) return 'hunk';
  if (line.startsWith('+')) return 'added';
  if (line.startsWith('-')) return 'removed';
  return 'context';
}

// The `-a,b +c,d` between a hunk line's two `@@` marks. The marks stay out of
// the regex because scripts/check-git-boundaries.mts reports any regex with an
// `@` before a `:` as a remote URL parser.
const HUNK_RANGES = /^-\d+(?:,(\d+))? \+\d+(?:,(\d+))?$/;

function hunkCounts(line: string): RegExpExecArray | null {
  const end = line.indexOf(' @@', 2);
  if (!line.startsWith('@@ ') || end < 0) return null;
  return HUNK_RANGES.exec(line.slice(3, end));
}

/**
 * The kind of each line, in order. Inside a hunk body the first character
 * decides, so `--- x` is removed and `+++x` is added. The body ends once the
 * `@@ -a,b +c,d @@` counts are used up (an omitted count means 1), or at the
 * first line no body line can start with, which keeps a hostile or wrong count
 * from swallowing the next file's headers. Every line gets a kind.
 */
export function diffLineKinds(lines: readonly string[]): DiffLineKind[] {
  let oldLeft = 0;
  let newLeft = 0;
  return lines.map((line) => {
    const inHunk = oldLeft > 0 || newLeft > 0;
    const first = line.charAt(0);
    if (inHunk && first === '+') {
      newLeft = Math.max(0, newLeft - 1);
      return 'added';
    }
    if (inHunk && first === '-') {
      oldLeft = Math.max(0, oldLeft - 1);
      return 'removed';
    }
    if (inHunk && (first === ' ' || first === '')) {
      oldLeft = Math.max(0, oldLeft - 1);
      newLeft = Math.max(0, newLeft - 1);
      return 'context';
    }
    // `\ No newline at end of file` belongs to the hunk but uses no count.
    if (inHunk && first === '\\') return 'context';

    oldLeft = 0;
    newLeft = 0;
    const kind = diffLineKind(line);
    if (kind === 'hunk') {
      const counts = hunkCounts(line);
      if (counts) {
        oldLeft = Number(counts[1] ?? 1);
        newLeft = Number(counts[2] ?? 1);
      }
    }
    return kind;
  });
}

/** The diff's lines, without the empty one a final `\n` would leave. */
export function diffLines(diff: string): string[] {
  const lines = diff.split('\n');
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  return lines;
}

const styles = stylex.create({
  // Fills the box's scroll width, so a line's background runs past short lines.
  code: {
    display: 'block',
    minWidth: 'max-content',
  },
  line: {
    display: 'block',
    // Keeps an empty line one line tall.
    minHeight: '1lh',
    paddingInline: 'var(--space-2)',
  },
  header: {
    color: 'var(--color-diff-header-fg)',
    fontWeight: 'var(--font-weight-semibold)',
  },
  hunk: {
    backgroundColor: 'var(--color-diff-hunk-bg)',
    color: 'var(--color-diff-hunk-fg)',
  },
  added: {
    backgroundColor: 'var(--color-diff-added-bg)',
    color: 'var(--color-diff-added-fg)',
  },
  removed: {
    backgroundColor: 'var(--color-diff-removed-bg)',
    color: 'var(--color-diff-removed-fg)',
  },
  context: {
    color: 'var(--color-diff-context-fg)',
  },
});

export interface DiffViewProps {
  diff: string;
  title?: string | undefined;
}

export function DiffView({ diff, title }: DiffViewProps) {
  const lines = diffLines(diff);
  const kinds = diffLineKinds(lines);
  return (
    <div {...stylex.props(codeFrameStyles.root)}>
      {title !== undefined && <p {...stylex.props(codeFrameStyles.title)}>{title}</p>}
      <pre {...stylex.props(codeFrameStyles.box)}>
        <code {...stylex.props(styles.code)}>
          {lines.map((line, index) => {
            const kind = kinds[index]!;
            return (
              // Lines have no id of their own, so the key is the position.
              <span key={index} data-line-kind={kind} {...stylex.props(styles.line, styles[kind])}>
                {line}
              </span>
            );
          })}
        </code>
      </pre>
    </div>
  );
}
