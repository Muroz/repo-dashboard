// The one rule for which links in a note may leave the app. The renderer
// checks it before asking, and main checks it again before it calls
// `shell.openExternal`, since main never trusts the renderer.

const EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/**
 * Returns the URL, normalized by the URL parser, when it is an absolute
 * http, https or mailto URL. Returns `null` for anything else, including
 * relative links and values that are not strings.
 */
export function allowedExternalUrl(href: unknown): string | null {
  if (typeof href !== 'string') return null;
  let parsed: URL;
  try {
    parsed = new URL(href);
  } catch {
    return null;
  }
  return EXTERNAL_PROTOCOLS.has(parsed.protocol) ? parsed.href : null;
}
