// stylelint.pending.json holds exactly the renderer files that still break
// ADR-0017 clause 3, and both checks skip exactly those files.

import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import config from '../../stylelint.config.mjs';
import { readPendingList } from './helpers/pendingList';
import { TOKENS_FILE } from './helpers/rendererFiles';
import { currentOffenders } from './helpers/styleOffenders';

describe('stylelint.pending.json', () => {
  const pending = readPendingList();

  it('lists only renderer .css and .tsx files that exist', () => {
    for (const file of pending) {
      expect(file).toMatch(/^src\/renderer\/.+\.(css|tsx)$/);
      expect(existsSync(file), file).toBe(true);
    }
  });

  it('holds exactly the files that still contain literal values, sorted', async () => {
    expect(pending).toEqual(await currentOffenders());
  });

  it('never lists tokens.css', () => {
    expect(pending).not.toContain(TOKENS_FILE);
  });

  it('makes lint:styles skip tokens.css and the listed .css files, and nothing else', () => {
    expect(config.ignoreFiles).toEqual([TOKENS_FILE, ...pending.filter((file) => file.endsWith('.css'))]);
  });
});
