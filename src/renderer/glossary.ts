// What each status label on a card means. Cards show an entry on hover and
// keyboard focus (`TermLabel`), and the Legend dialog lists them all. Add an
// entry here for every new status label a card shows.
//
// Keep every entry plain static text, with no URL or link: the app loads no
// remote content (clause 1 of
// `docs/flow/adr/0002-the-app-makes-no-network-requests-any-future-fetch.md`).
// `glossary.test.ts` checks this.

/** How a card styles the label, so the Legend can show the same sample. */
export type TermLook = 'plain' | 'label' | 'mono' | 'muted' | 'hint';

export interface GlossaryEntry {
  /** The term's name in the Legend. */
  label: string;
  /** At most two sentences. */
  explanation: string;
  /** The label as a card shows it. */
  sample: string;
  look: TermLook;
}

export const glossary = {
  branch: {
    label: 'Branch name',
    explanation: 'The branch you have checked out. New commits go on this branch.',
    sample: 'main',
    look: 'plain',
  },
  detached: {
    label: 'Detached',
    explanation:
      'You have checked out a commit rather than a branch. New commits here belong to no branch until you create one.',
    sample: 'Detached',
    look: 'label',
  },
  clean: {
    label: 'Clean',
    explanation: 'The working folder matches the last commit. Nothing is staged, modified or untracked.',
    sample: 'Clean',
    look: 'plain',
  },
  staged: {
    label: 'Staged',
    explanation: 'Files with changes you have added with git add. The next commit will include them.',
    sample: '3 staged',
    look: 'plain',
  },
  modified: {
    label: 'Modified',
    explanation: 'Tracked files you have changed but not staged. The next commit leaves them out unless you add them.',
    sample: '2 modified',
    look: 'plain',
  },
  untracked: {
    label: 'Untracked',
    explanation: 'New files git does not track yet. Add them to include them in a commit.',
    sample: '5 untracked',
    look: 'plain',
  },
  ahead: {
    label: 'Ahead',
    explanation: 'Commits on your branch that its upstream does not have. Push to send them.',
    sample: '2 ahead',
    look: 'plain',
  },
  behind: {
    label: 'Behind',
    explanation: 'Commits on the upstream that your branch does not have. Pull to get them.',
    sample: '1 behind',
    look: 'plain',
  },
  asOfLastFetch: {
    label: 'As of last fetch',
    explanation:
      'Ahead and behind compare with the upstream as git last fetched it. The app fetches only when Fetch on refresh is on in Settings, so the server may have changed since.',
    sample: 'as of last fetch',
    look: 'hint',
  },
  upstream: {
    label: 'Upstream',
    explanation:
      'The remote branch the current branch tracks. Ahead and behind count against it.',
    sample: 'origin/main',
    look: 'mono',
  },
  noUpstream: {
    label: 'No upstream',
    explanation: 'The current branch tracks no remote branch. With nothing to compare against, the card shows no ahead or behind.',
    sample: 'No upstream',
    look: 'muted',
  },
  remote: {
    label: 'Remote',
    explanation: 'The address of the server copy of this repo. You push to it and pull from it.',
    sample: 'git@example.com:you/app.git',
    look: 'mono',
  },
  noRemote: {
    label: 'No remote',
    explanation: 'This repo has no server copy set up. It exists only on this computer.',
    sample: 'No remote',
    look: 'muted',
  },
  prunable: {
    label: 'Prunable',
    explanation: 'Git marks this worktree for removal, usually because its folder is gone. git worktree prune would remove its record.',
    sample: 'Prunable',
    look: 'label',
  },
  missing: {
    label: 'Missing',
    explanation: 'The folder of this worktree no longer exists on disk. Git still lists it until you prune it.',
    sample: 'Missing',
    look: 'label',
  },
} as const satisfies Record<string, GlossaryEntry>;

export type Term = keyof typeof glossary;

export const TERMS = Object.keys(glossary) as Term[];
