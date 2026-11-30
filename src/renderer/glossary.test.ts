import { describe, expect, it } from 'vitest';
import { glossary, TERMS } from './glossary';

const sentences = (text: string) => text.split(/[.!?](?:\s|$)/).filter((part) => part.trim() !== '');

describe('glossary', () => {
  it('has an entry for every term a card or worktree row shows', () => {
    expect(TERMS).toEqual(
      expect.arrayContaining([
        'branch',
        'detached',
        'clean',
        'staged',
        'modified',
        'untracked',
        'ahead',
        'behind',
        'asOfLastFetch',
        'noUpstream',
        'noRemote',
        'remote',
        'upstream',
        'prunable',
        'missing',
      ]),
    );
  });

  it.each(TERMS)('explains %s in one or two sentences', (term) => {
    const count = sentences(glossary[term].explanation).length;
    expect(count).toBeGreaterThanOrEqual(1);
    expect(count).toBeLessThanOrEqual(2);
  });

  it('says a remote is the address of the server copy', () => {
    expect(glossary.remote.explanation).toMatch(/address of the server copy/);
  });

  it('says the upstream is the tracked remote branch that ahead and behind count against', () => {
    expect(glossary.upstream.explanation).toMatch(/remote branch the current branch tracks/);
    expect(glossary.upstream.explanation).toMatch(/Ahead and behind count against it/);
  });

  it('holds no URL or link in any field', () => {
    for (const term of TERMS) {
      for (const value of Object.values(glossary[term])) {
        expect(value).not.toMatch(/http|<a|www\./i);
      }
    }
  });
});
