// Finds the filter drivers a scanned repo defines in its own config.
//
// A filter driver is a `[filter "<name>"]` config section whose `clean`,
// `smudge` or `process` key names a command. `.gitattributes` picks the driver
// per path, and `git status` runs `clean` or `process` on changed files. A repo
// can define both halves itself, so runGit switches off every name found here
// before it runs `git status`.

import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// git stops following includes at the same depth.
const MAX_INCLUDE_DEPTH = 10;

const SECTION_HEADER = /^\s*\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\](.*)$/;
const PATH_KEY = /^\s*path\s*=(.*)$/i;

export interface ParsedConfig {
  filterNames: string[];
  includePaths: string[];
}

function unescape(text: string): string {
  return text.replace(/\\(.)/g, '$1');
}

// Strips quotes, escapes and a trailing `#` or `;` comment from a config value.
function parseValue(raw: string): string {
  let value = '';
  let quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i]!;
    if (char === '\\' && i + 1 < raw.length) value += raw[++i];
    else if (char === '"') quoted = !quoted;
    else if (!quoted && (char === '#' || char === ';')) break;
    else value += char;
  }
  return value.trim();
}

/** Reads filter names and include paths from the text of one config file. */
export function parseConfig(text: string): ParsedConfig {
  const filterNames: string[] = [];
  const includePaths: string[] = [];
  let section = '';

  for (const line of text.split(/\r?\n/)) {
    let body = line;
    const header = SECTION_HEADER.exec(line);
    if (header) {
      const [, rawName, quotedSub, rest] = header;
      const name = rawName!.toLowerCase();
      const dot = name.indexOf('.');
      // `[filter.x]` is the old spelling of `[filter "x"]`; git lowercases it.
      section = dot === -1 ? name : name.slice(0, dot);
      const subsection =
        quotedSub !== undefined ? unescape(quotedSub) : dot === -1 ? undefined : name.slice(dot + 1);
      if (section === 'filter' && subsection !== undefined) filterNames.push(subsection);
      body = rest ?? '';
    }
    // Over-collecting is harmless, so every includeIf path counts whatever
    // its condition.
    if (section === 'include' || section === 'includeif') {
      const match = PATH_KEY.exec(body);
      if (match) includePaths.push(parseValue(match[1]!));
    }
  }
  return { filterNames, includePaths };
}

function resolveInclude(includePath: string, fromFile: string): string {
  if (includePath === '~' || includePath.startsWith('~/')) {
    return path.join(os.homedir(), includePath.slice(1));
  }
  return path.resolve(path.dirname(fromFile), includePath);
}

/**
 * Collects filter names from the given config files and every file they
 * include. Missing or unreadable files count as empty.
 */
export async function collectFilterNames(configFiles: readonly string[]): Promise<string[]> {
  const names = new Set<string>();
  // Shallowest depth each file was read at. A file first reached deep in the
  // walk may hit the depth limit before its own includes are read, so a
  // shallower path to it must read it again.
  const shallowest = new Map<string, number>();

  async function visit(file: string, depth: number): Promise<void> {
    if (depth > MAX_INCLUDE_DEPTH) return;
    const previous = shallowest.get(file);
    if (previous !== undefined && previous <= depth) return;
    shallowest.set(file, depth);
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch {
      return;
    }
    const parsed = parseConfig(text);
    for (const name of parsed.filterNames) names.add(name);
    for (const include of parsed.includePaths) {
      if (include) await visit(resolveInclude(include, file), depth + 1);
    }
  }

  for (const file of configFiles) await visit(file, 0);
  return [...names];
}
