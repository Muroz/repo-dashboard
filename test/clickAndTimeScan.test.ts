// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';
import {
  classifyListingTime,
  clickAndTimeScan,
  LIST_FAIL_MS,
  LIST_TARGET_MS,
} from '../e2e/clickAndTimeScan';

const later = (fn: () => void): void => void setTimeout(fn, 5);

/** Adds a Refresh button whose click runs `onClick`. */
function refreshButton(onClick: (button: HTMLButtonElement) => void): void {
  const button = document.createElement('button');
  button.textContent = 'Refresh';
  button.addEventListener('click', () => onClick(button));
  document.body.append(button);
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('clickAndTimeScan', () => {
  it.each<[string, (button: HTMLButtonElement) => void]>([
    [
      'sets and clears aria-busy before the observer runs',
      (b) => {
        b.setAttribute('aria-busy', 'true');
        b.setAttribute('aria-busy', 'false');
      },
    ],
    [
      'sets and removes aria-busy before the observer runs',
      (b) => {
        b.setAttribute('aria-busy', 'true');
        b.removeAttribute('aria-busy');
      },
    ],
    [
      'clears aria-busy in a later task',
      (b) => {
        b.setAttribute('aria-busy', 'true');
        later(() => b.setAttribute('aria-busy', 'false'));
      },
    ],
    [
      'sets and clears aria-busy in later tasks',
      (b) =>
        later(() => {
          b.setAttribute('aria-busy', 'true');
          later(() => b.setAttribute('aria-busy', 'false'));
        }),
    ],
  ])('resolves when the scan %s', async (_name, onClick) => {
    refreshButton(onClick);
    await expect(clickAndTimeScan(1000)).resolves.toBeGreaterThanOrEqual(0);
  });

  it.each<[string, (button: HTMLButtonElement) => void]>([
    ['never sets aria-busy', () => {}],
    ['only sets aria-busy to false', (b) => b.setAttribute('aria-busy', 'false')],
    ['never clears aria-busy', (b) => b.setAttribute('aria-busy', 'true')],
  ])('rejects after the timeout when the scan %s', async (_name, onClick) => {
    refreshButton(onClick);
    await expect(clickAndTimeScan(50)).rejects.toThrow('Refresh did not finish within 50 ms');
  });

  it('rejects when there is no Refresh button', async () => {
    await expect(clickAndTimeScan(50)).rejects.toThrow('no Refresh button');
  });

  // page.evaluate runs this function's source in the page, where module names don't exist.
  it('uses none of the listing-time names from its module', () => {
    const source = clickAndTimeScan.toString();
    for (const name of ['LIST_TARGET_MS', 'LIST_FAIL_MS', 'classifyListingTime']) {
      expect(source).not.toContain(name);
    }
  });
});

describe('classifyListingTime', () => {
  it('uses a 3000 ms target and a 4000 ms fail limit', () => {
    expect(LIST_TARGET_MS).toBe(3000);
    expect(LIST_FAIL_MS).toBe(4000);
  });

  it.each([
    [0, 'pass'],
    [3000, 'pass'],
    [3001, 'warn'],
    [4000, 'warn'],
    [4001, 'fail'],
  ] as const)('classifies %i ms as %s', (ms, verdict) => {
    expect(classifyListingTime(ms).verdict).toBe(verdict);
  });

  it('says the warning missed the ADR-0005 3-second target', () => {
    const r = classifyListingTime(3001);
    expect(r.verdict).toBe('warn');
    const message = r.verdict === 'warn' ? r.message : '';
    for (const part of ['3001', 'ADR-0005', '3-second target']) expect(message).toContain(part);
  });

  it('names the time and the limit in the failure', () => {
    const r = classifyListingTime(4001);
    expect(r.verdict).toBe('fail');
    const message = r.verdict === 'fail' ? r.message : '';
    for (const part of ['4001', '4000']) expect(message).toContain(part);
  });
});

/** Returns `line:column` for every numeric literal in `source` whose value is 2500. */
function find2500(fileName: string, source: string): string[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const hits: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isNumericLiteral(node) && Number(node.text) === 2500) {
      const { line, character } = file.getLineAndCharacterOfPosition(node.getStart(file));
      hits.push(`${line + 1}:${character + 1}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return hits;
}

function tsFilesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : tsFilesUnder(full);
    return entry.isFile() && entry.name.endsWith('.ts') ? [full] : [];
  });
}

// The benchmark's 2500 ms scan-end limit never becomes an e2e limit (ADR-0052 clause 8).
describe('the 2500 ms benchmark limit stays out of e2e', () => {
  it('reports const limit = 2500;', () => {
    expect(find2500('sample.ts', 'const limit = 2500;')).toEqual(['1:15']);
  });

  it('reports 2500 written another way, and not 25000', () => {
    expect(find2500('sample.ts', 'const a = 2_500;\nconst b = 25000;')).toEqual(['1:11']);
  });

  it('finds nothing in any .ts file under e2e/', () => {
    const files = tsFilesUnder(path.resolve(__dirname, '../e2e'));
    expect(files.length).toBeGreaterThan(0);
    const hits = files.flatMap((file) => find2500(file, readFileSync(file, 'utf8')).map((at) => `${file}:${at}`));
    expect(hits).toEqual([]);
  });
});
