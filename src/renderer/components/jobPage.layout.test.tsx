// The job page's blocks, measured in Chromium: the PageHeader, the main block
// (the open question, the progress or the result) and History sit exactly
// `--space-section` apart (ADR-0070 clause 4).

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginDecision, PluginJobRecord, PluginJobsApi } from '../../shared/types';
import { JobThreadPage, QUESTION_HEADING } from '../plugins/JobThreadPage';
import { applyPush, createJobsStore, initialJobsState, jobsLoaded, JobsStoreProvider, type JobsState } from '../store/jobsStore';

afterEach(cleanup);

const PLUGIN = '/plugins/flow';
const REPO = '/code/app';
const KEY = { pluginPath: PLUGIN, jobId: 'job-1' };
const T = '2026-12-01T10:00:00.000Z';
const pending = () => new Promise<never>(() => {});

const DECISION: PluginDecision = {
  type: 'decision',
  id: 'gate',
  title: 'Merge the branch?',
  summary: 'All checks passed.',
  options: [{ id: 'merge', label: 'Merge' }],
};

const record = (over: Partial<PluginJobRecord>): PluginJobRecord => ({
  ...KEY,
  actionId: 'build',
  input: {},
  repo: REPO,
  startedAt: T,
  state: 'running',
  history: { entries: [{ actor: 'you', at: Date.parse(T), kind: 'start', data: { input: [] } }], dropped: 0 },
  lastOpenedAt: null,
  ...over,
});

/** What `property` computes to when set to `var(token)`, so Chromium resolves the token chain. */
function resolved(property: string, token: string): string {
  const probe = document.createElement('div');
  probe.style.setProperty(property, `var(${token})`);
  document.body.append(probe);
  const value = getComputedStyle(probe).getPropertyValue(property);
  probe.remove();
  expect(value).not.toBe('');
  return value;
}

async function showPage(state: JobsState) {
  const jobs: Pick<PluginJobsApi, 'openJob' | 'markJobOpened' | 'answer' | 'cancel' | 'runAction'> = {
    openJob: vi.fn(pending),
    markJobOpened: vi.fn(pending),
    answer: vi.fn(pending),
    cancel: vi.fn(pending),
    runAction: vi.fn(pending),
  };
  render(
    <JobsStoreProvider value={createJobsStore(null, state)}>
      <JobThreadPage
        {...KEY}
        actions={[{ id: 'build', label: 'Build', scope: 'repo', cancellable: true }]}
        needsReview={false}
        jobs={jobs}
        openLink={vi.fn(pending)}
        onOpenJob={vi.fn()}
        openPage={vi.fn(pending)}
        origin="repos"
        repoName={() => 'app'}
        onOpenRepos={vi.fn()}
        onOpenJobs={vi.fn()}
        onOpenRepo={vi.fn()}
      />
    </JobsStoreProvider>,
  );
  await act(async () => {});
}

const loaded = (over: Partial<PluginJobRecord>) => jobsLoaded(initialJobsState, [record(over)]);

describe('job page block spacing', () => {
  it.each<[string, () => JobsState, string | null]>([
    ['the open question', () => applyPush(loaded({ state: 'waiting' }), { type: 'decision', key: KEY, decision: DECISION }), QUESTION_HEADING],
    ['the progress block', () => loaded({ state: 'running' }), null],
    ['the result', () => loaded({ state: 'done', outcome: 'done', summary: 'All built.' }), 'Result'],
  ])('puts --space-section above and below %s', async (_name, state, region) => {
    await showPage(state());
    const space = parseFloat(resolved('row-gap', '--space-section'));
    expect(space).toBeGreaterThan(0);

    const block = screen.getByTestId('job-main').firstElementChild!;
    if (region !== null) expect(block).toBe(screen.getByRole('region', { name: region }));
    const header = document.querySelector('.page-header')!.getBoundingClientRect();
    const main = block.getBoundingClientRect();
    const history = screen.getByTestId('job-history').getBoundingClientRect();

    expect(main.top - header.bottom).toBeCloseTo(space, 1);
    expect(history.top - main.bottom).toBeCloseTo(space, 1);
  });
});
