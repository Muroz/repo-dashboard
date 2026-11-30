import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectConnectionKeys, collectFilterNames, parseConfig } from '../src/main/git/repoFilters';

describe('parseConfig', () => {
  it('reads a filter header that follows another header on the same line', () => {
    expect(parseConfig('[core][filter "x"] clean = evil\n').filterNames).toEqual(['x']);
  });
});

describe('collectConnectionKeys', () => {
  it('finds http keys in an included file and reports none for a clean config', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-conn-'));
    try {
      writeFileSync(path.join(dir, 'config'), '[include]\n\tpath = more\n[core]\n\tbare = false\n');
      writeFileSync(path.join(dir, 'clean'), '[core]\n\tbare = false\n');
      writeFileSync(path.join(dir, 'more'), '[http "https://a.example"]\n\tsaveCookies = true\n');
      expect(await collectConnectionKeys([path.join(dir, 'config')])).toEqual(['http.https://a.example.savecookies']);
      expect(await collectConnectionKeys([path.join(dir, 'clean'), path.join(dir, 'missing')])).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('collectFilterNames', () => {
  it('rereads an include file reached again at a shallower depth', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-inc-'));
    try {
      // `config` includes `chain0`, each `chainN` includes the next, and
      // `chain8` includes `mid`, which includes `leaf`. The walk first reads
      // `mid` at depth 10, the limit, so it skips `leaf`. `config` also
      // includes `mid` directly, and at depth 1 the walk must read `leaf`.
      const include = (file: string) => `[include]\n\tpath = ${file}\n`;
      writeFileSync(path.join(dir, 'config'), include('chain0') + include('mid'));
      for (let i = 0; i < 9; i++) {
        writeFileSync(path.join(dir, `chain${i}`), include(i === 8 ? 'mid' : `chain${i + 1}`));
      }
      writeFileSync(path.join(dir, 'mid'), include('leaf'));
      writeFileSync(path.join(dir, 'leaf'), '[filter "deep"]\n\tclean = evil\n');

      expect(await collectFilterNames([path.join(dir, 'config')])).toEqual(['deep']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
