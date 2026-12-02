// The allowlist file must stay byte for byte as ADR-0036 left it, when the
// `git config` shape became the user's credential lookup. Worktree support
// adds no git command (ADR-0020 clause 2). A change to the file needs an ADR
// that amends ADR-0001 clause 3, and then a new hash here.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ALLOWLIST = path.join(import.meta.dirname, '..', '..', 'src', 'main', 'git', 'allowlist.ts');
const ALLOWLIST_SHA256 = '8ccb2979523ae679f0200cf96ab6cb298ea579eeaf90226ef961af512c63c25e';

describe('the git allowlist', () => {
  it('is unchanged since the credential lookup shape', () => {
    const hash = createHash('sha256').update(readFileSync(ALLOWLIST)).digest('hex');
    expect(hash).toBe(ALLOWLIST_SHA256);
  });
});
