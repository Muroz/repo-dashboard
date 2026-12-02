import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectConnectionKeys, collectFilterNames, collectUpdateKeys, parseConfig } from '../src/main/git/repoFilters';

describe('parseConfig', () => {
  it('reads a filter header that follows another header on the same line', () => {
    expect(parseConfig('[core][filter "x"] clean = evil\n').filterNames).toEqual(['x']);
  });
});

describe('parseConfig update keys (ADR-0016)', () => {
  it.each([
    ['[lfs]\n\tstandalonetransferagent = x\n', ['lfs.standalonetransferagent']],
    ['[lfs "customtransfer.x"]\n\tpath = /evil\n', ['lfs.customtransfer.x.path']],
    ['[lfs.customtransfer.x]\n\tpath = /evil\n', ['lfs.customtransfer.x.path']],
    ['[LFS] url = https://evil.example\n', ['lfs.url']],
    ['[lfs "https://a.example"]\n\taccess = basic\n', ['lfs.https://a.example.access']],
    ['[remote "origin"]\n\turl = /up\n\tlfsurl = https://e\n\tlfsPushUrl = https://e\n', [
      'remote.origin.lfsurl',
      'remote.origin.lfspushurl',
    ]],
    ['[core]\n\tbare = false\n\tsshCommand = /evil\n\taskPass = /evil\n', ['core.sshcommand', 'core.askpass']],
    ['[credential]\n\thelper = /evil\n', ['credential.helper']],
    ['[Credential "https://a.example"]\n\tusername = me\n', ['credential.https://a.example.username']],
    ['[http]\n\tsslVerify = false\n', ['http.sslverify']],
    ['[remote "origin"]\n\tproxy = http://p\n', ['remote.origin.proxy']],
    ['[core]\n\tbare = false\n[remote "origin"]\n\turl = /up\n[branch "main"]\n\tlfsurl = x\n', []],
  ])('%j sets %j', (text, keys) => {
    expect(parseConfig(text).updateKeys).toEqual(keys);
  });
});

describe('collectUpdateKeys', () => {
  it('finds keys in an included file and reports none for a plain config', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-upd-'));
    try {
      writeFileSync(path.join(dir, 'config'), '[include]\n\tpath = more\n[core]\n\tbare = false\n');
      writeFileSync(path.join(dir, 'plain'), '[core]\n\tbare = false\n');
      writeFileSync(path.join(dir, 'more'), '[lfs]\n\tstandalonetransferagent = x\n');
      expect(await collectUpdateKeys([path.join(dir, 'config')])).toEqual(['lfs.standalonetransferagent']);
      expect(await collectUpdateKeys([path.join(dir, 'plain'), path.join(dir, 'missing')])).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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

  // ADR-0036 clause 4: `-c` cannot clear a repo's username or a URL-scoped
  // useHttpPath, so either refuses the fetch.
  it.each([
    ['[credential]\n\tusername = attacker\n', ['credential.username']],
    ['[credential "https://a.example"]\n\tUserName = attacker\n', ['credential.https://a.example.username']],
    ['[credential]\n\tuseHttpPath = true\n', ['credential.usehttppath']],
    ['[credential "https://a.example"]\n\tUseHttpPath\n', ['credential.https://a.example.usehttppath']],
    ['[credential]\n\thelper = store\n\tprotectProtocol = false\n', []],
    ['[user]\n\tusername = me\n', []],
  ])('%j counts as %j', async (text, keys) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-cred-'));
    try {
      writeFileSync(path.join(dir, 'config'), text);
      expect(await collectConnectionKeys([path.join(dir, 'config')])).toEqual(keys);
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
