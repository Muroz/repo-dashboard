// Worktree support adds no git command (ADR-0020 clause 2). The allowlist
// file must stay byte for byte as it was. A change to it needs an ADR that
// amends ADR-0001 clause 3, and then a new hash here.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ALLOWLIST = path.join(import.meta.dirname, '..', '..', 'src', 'main', 'git', 'allowlist.ts');
const ALLOWLIST_SHA256 = '0f93634d66b9880efc1bf298722caeb84168de027a59e03428b4d9a7c62338f4';

describe('the git allowlist', () => {
  it('is unchanged by worktree support', () => {
    const hash = createHash('sha256').update(readFileSync(ALLOWLIST)).digest('hex');
    expect(hash).toBe(ALLOWLIST_SHA256);
  });
});
