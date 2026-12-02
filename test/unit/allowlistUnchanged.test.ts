// The allowlist file must stay byte for byte as ADR-0044 left it, when
// `credential fill` joined the shapes ADR-0036 left. Worktree support adds no
// git command (ADR-0020 clause 2). A change to the file needs an ADR that
// amends ADR-0001 clause 3, and then a new hash here.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateGitArgs } from '../../src/main/git/allowlist';

const ALLOWLIST = path.join(import.meta.dirname, '..', '..', 'src', 'main', 'git', 'allowlist.ts');
const ALLOWLIST_SHA256 = '6e52401d59062bdd6b3eda48c51255f47cfc1006324d5dc46a6649db2850dbef';

describe('the git allowlist', () => {
  it('is unchanged since the credential fill shape', () => {
    const hash = createHash('sha256').update(readFileSync(ALLOWLIST)).digest('hex');
    expect(hash).toBe(ALLOWLIST_SHA256);
  });

  it('accepts credential fill and no other credential command', () => {
    expect(validateGitArgs(['credential', 'fill'])).toEqual({ ok: true });
    for (const sub of ['approve', 'reject', 'store', 'get', 'erase']) {
      expect(validateGitArgs(['credential', sub]).ok).toBe(false);
    }
    expect(validateGitArgs(['credential']).ok).toBe(false);
  });
});
