// ADR-0017 clause 2: only tokens.css names a raw palette step.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TOKENS_FILE, rendererFiles } from './helpers/rendererFiles';

describe('palette tokens', () => {
  const files = rendererFiles(['.css', '.tsx']).filter((file) => file !== TOKENS_FILE);

  it('scans the renderer sources', () => {
    expect(files.length).toBeGreaterThan(0);
    expect(rendererFiles(['.css'])).toContain(TOKENS_FILE);
  });

  it('declares the palette in tokens.css', () => {
    expect(readFileSync(TOKENS_FILE, 'utf8')).toMatch(/--palette-indigo-\d+:/);
  });

  it('is named by no other .css or .tsx file under src/renderer', () => {
    const offenders = files.filter((file) => readFileSync(file, 'utf8').includes('--palette-'));
    expect(offenders).toEqual([]);
  });
});
