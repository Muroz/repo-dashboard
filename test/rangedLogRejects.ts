// Ranged `git log` argument lists the allowlist must refuse (ADR-0010 clauses
// 1 and 2). Shared by the allowlist test and the runGit test, which checks
// that none of them spawns git.

import { COMMIT_LOG_FORMAT } from '../src/main/git/allowlist';

const FORMAT = `--format=${COMMIT_LOG_FORMAT}`;
const log = (...rest: string[]) => ['log', ...rest];

export const RANGED_LOG_REJECTS: { name: string; args: string[] }[] = [
  { name: 'a commit range', args: log('--no-show-signature', FORMAT, '--max-count=100', 'HEAD~3..HEAD') },
  { name: 'a named upstream', args: log('--no-show-signature', FORMAT, '--max-count=100', 'origin/main..HEAD') },
  { name: 'a symmetric range', args: log('--no-show-signature', FORMAT, '--max-count=100', '@{upstream}...HEAD') },
  { name: 'no range', args: log('--no-show-signature', FORMAT, '--max-count=100') },
  {
    name: 'an extra argument',
    args: log('--no-show-signature', FORMAT, '--max-count=100', '@{upstream}..HEAD', '--', 'x'),
  },
  {
    name: 'an extra option before the range',
    args: log('--no-show-signature', FORMAT, '--max-count=100', '--all', '@{upstream}..HEAD'),
  },
  { name: 'arguments out of order', args: log('--no-show-signature', '--max-count=100', FORMAT, '@{upstream}..HEAD') },
  { name: 'a count above 100', args: log('--no-show-signature', FORMAT, '--max-count=101', '@{upstream}..HEAD') },
  { name: 'a count of 1000', args: log('--no-show-signature', FORMAT, '--max-count=1000', '@{upstream}..HEAD') },
  { name: 'a count of 0', args: log('--no-show-signature', FORMAT, '--max-count=0', '@{upstream}..HEAD') },
  { name: 'a negative count', args: log('--no-show-signature', FORMAT, '--max-count=-1', '@{upstream}..HEAD') },
  { name: 'a leading-zero count', args: log('--no-show-signature', FORMAT, '--max-count=050', '@{upstream}..HEAD') },
  { name: 'a non-numeric count', args: log('--no-show-signature', FORMAT, '--max-count=ten', '@{upstream}..HEAD') },
  { name: 'a fractional count', args: log('--no-show-signature', FORMAT, '--max-count=1.5', '@{upstream}..HEAD') },
  { name: 'a short count option', args: log('--no-show-signature', FORMAT, '-n', '100', '@{upstream}..HEAD') },
  { name: 'a missing --no-show-signature', args: log(FORMAT, '--max-count=100', '@{upstream}..HEAD') },
  { name: 'a --show-signature', args: log('--show-signature', FORMAT, '--max-count=100', '@{upstream}..HEAD') },
  {
    name: 'a format with %G?',
    args: log('--no-show-signature', '--format=%h%x00%G?%x00', '--max-count=100', '@{upstream}..HEAD'),
  },
  {
    name: 'a format with %GS',
    args: log('--no-show-signature', `--format=${COMMIT_LOG_FORMAT}%GS`, '--max-count=100', '@{upstream}..HEAD'),
  },
  {
    name: 'another format string',
    args: log('--no-show-signature', '--format=%H%x00%s', '--max-count=100', '@{upstream}..HEAD'),
  },
  {
    name: 'the format as --pretty',
    args: log('--no-show-signature', `--pretty=format:${COMMIT_LOG_FORMAT}`, '--max-count=100', '@{upstream}..HEAD'),
  },
  {
    name: 'a leading -c',
    args: ['-c', 'log.showSignature=true', ...log('--no-show-signature', FORMAT, '--max-count=100', '@{upstream}..HEAD')],
  },
];
