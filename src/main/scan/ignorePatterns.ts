// Checks an ignore pattern before settings save it. The walker matches each
// pattern against a folder's path relative to its root (ADR-0003 clause 3),
// so this rejects patterns that could never match such a path.

import picomatch from 'picomatch';

// Keep in step with `compileIgnore` in `walker.ts`. The walker does not import
// this module because a test pins its imports to the filesystem and picomatch.
const IGNORE_GLOB_OPTIONS = { dot: true } as const;

// The renderer is untrusted, so main caps what it may save. Settings list
// items are folder names or short paths, far below this limit. The settings
// store caps the list length (`SETTINGS_LIST_CAP`).
export const MAX_ITEM_LENGTH = 256;

export type PatternCheck = { ok: true; pattern: string } | { ok: false; error: string };

/** Trims `input` and returns it if it is a glob the walker can use. */
export function checkIgnorePattern(input: unknown): PatternCheck {
  if (typeof input !== 'string' || input.trim() === '') {
    return { ok: false, error: 'Enter a pattern.' };
  }
  const pattern = input.trim();
  if (pattern.length > MAX_ITEM_LENGTH) {
    return { ok: false, error: `Use at most ${MAX_ITEM_LENGTH} characters.` };
  }
  if (pattern.startsWith('/')) {
    return { ok: false, error: 'Use a path relative to the root, without a leading "/".' };
  }
  // A leading "!" negates the whole pattern, and `!(x)` at the start matches
  // every top-level folder but x. Either way the walker would skip almost
  // everything.
  if (pattern.startsWith('!')) {
    return { ok: false, error: 'A leading "!" inverts the match and would skip almost every folder. Write "\\!" to match a literal "!".' };
  }
  // Relative paths from the walker never hold these segments. A trailing "/"
  // is fine: the walker also tests each folder with one.
  const segments = pattern.replace(/\/$/, '').split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return { ok: false, error: 'Remove "..", "." and empty segments; patterns match paths inside each root.' };
  }
  let source: string;
  try {
    // The walker compiles without `strictBrackets`, which quietly treats an
    // unclosed bracket as a literal. Strict mode here catches the typo instead.
    source = picomatch.makeRe(pattern, { ...IGNORE_GLOB_OPTIONS, strictBrackets: true }).source;
  } catch (error) {
    return { ok: false, error: `Invalid pattern: ${error instanceof Error ? error.message : String(error)}` };
  }
  // picomatch compiles some broken patterns, such as a trailing backslash or
  // the range `[z-a]`, to a regex that matches nothing.
  if (source === '$^') return { ok: false, error: 'This pattern can never match a folder.' };
  return { ok: true, pattern };
}
