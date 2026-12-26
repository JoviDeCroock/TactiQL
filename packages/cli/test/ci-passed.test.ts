/** When main skips CI because `pnpm test:ci` ran it (scripts/ci/passed.ts): never on less than a full green run. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type CommitRun, type RunJob, runsOf, runToFollow, saysGreen } from '../../../scripts/ci/passed.ts';

const now = Date.parse('2026-12-26T12:00:00Z');
const run: CommitRun = {
  id: 1,
  html_url: 'https://github.com/',
  event: 'push',
  head_branch: 'ci/0123456789ab',
  head_sha: 'commit',
  status: 'completed',
  conclusion: 'success',
  created_at: '2026-12-26T11:00:00Z',
};
// On a branch of ci/ the job that asks is skipped.
const jobs: RunJob[] = [
  { name: 'Tested before', conclusion: 'skipped' },
  { name: 'Suite 1', conclusion: 'success' },
  { name: 'Types', conclusion: 'success' },
];

describe('a run that says a commit is good', () => {
  it('is a green one of `pnpm test:ci`', () => expect(saysGreen(run, jobs, 'commit', now)).toBe(true));

  it('is also one of a pull request into main', () => {
    const pull = { ...run, event: 'pull_request', head_branch: 'feature', pull_requests: [{ base: { ref: 'main' } }] };
    expect(saysGreen(pull, jobs, 'commit', now)).toBe(true);
  });

  it('is also one that skipped the Next.js shards, which it does when they passed on the same files', () => {
    const skipped = { name: 'Next.js ${{ matrix.shard }}', conclusion: 'skipped' };
    expect(saysGreen(run, [...jobs, { name: 'Next.js inputs', conclusion: 'success' }, skipped], 'commit', now)).toBe(
      true,
    );
  });

  it.each<[string, Partial<CommitRun>]>([
    ['of another commit', { head_sha: 'other' }],
    ['of a pull request nobody knows the base of', { event: 'pull_request', pull_requests: [] }],
    ['of a pull request into a branch', { event: 'pull_request', pull_requests: [{ base: { ref: 'other' } }] }],
    ['of main, which may have skipped its jobs', { head_branch: 'main' }],
    ['that failed', { conclusion: 'failure' }],
    ['that has not ended', { status: 'in_progress', conclusion: null }],
    ['from the day before', { created_at: '2026-12-25T11:00:00Z' }],
  ])('is not one %s', (_, change) => expect(saysGreen({ ...run, ...change }, jobs, 'commit', now)).toBe(false));

  it.each<[string, RunJob[]]>([
    ['with a skipped check', [...jobs, { name: 'Suite 2', conclusion: 'skipped' }]],
    ['whose look at the Next.js files did not succeed', [...jobs, { name: 'Next.js inputs', conclusion: 'skipped' }]],
    ['with a failed Next.js shard', [...jobs, { name: 'Next.js 1', conclusion: 'failure' }]],
    ['with no check at all', jobs.slice(0, 1)],
  ])('is not one %s', (_, others) => expect(saysGreen(run, others, 'commit', now)).toBe(false));
});

it('knows the pull request of a run after the push to main that closed it', () => {
  const answers: Record<string, unknown> = {
    'actions/workflows/ci.yml/runs?head_sha=commit&per_page=100': {
      workflow_runs: [run, { ...run, event: 'pull_request', head_branch: 'feature', pull_requests: [] }],
    },
    'commits/commit/pulls': [
      { head: { sha: 'commit' }, base: { ref: 'main' } },
      { head: { sha: 'later' }, base: { ref: 'other' } },
    ],
  };
  const [ours, pull] = runsOf('commit', (path) => answers[path]);
  expect(ours).toBe(run);
  expect(pull!.pull_requests).toEqual([{ head: { sha: 'commit' }, base: { ref: 'main' } }]);
  expect(saysGreen(pull!, jobs, 'commit', now)).toBe(true);
});

describe('the run that `pnpm test:ci` shows in place of a new one', () => {
  const into = (ref: string) => ({
    ...run,
    event: 'pull_request',
    head_branch: 'feature',
    pull_requests: [{ base: { ref } }],
  });

  it.each<[string, CommitRun, boolean]>([
    ['one that is going', { ...run, status: 'in_progress', conclusion: null }, false],
    ['one that failed', { ...run, conclusion: 'failure' }, false],
    ['one of a pull request that has all of main', into('main'), true],
  ])('is %s', (_, found, merged) => expect(runToFollow([found], merged, now)).toBe(found));

  it.each<[string, CommitRun, boolean]>([
    ['one of a pull request that main moved past', into('main'), false],
    ['one of a pull request stacked on another branch', into('other'), true],
    ['one that was cancelled', { ...run, conclusion: 'cancelled' }, true],
    ['one from the day before', { ...run, created_at: '2026-12-25T11:00:00Z' }, true],
    ['one of main, which may have skipped its jobs', { ...run, head_branch: 'main' }, true],
  ])('is not %s', (_, found, merged) => expect(runToFollow([found], merged, now)).toBeUndefined());
});

it('every job of ci.yml that waits for another says when it runs: off main GitHub skips it else, as `tested` is', () => {
  const workflow = readFileSync(join(import.meta.dirname, '../../../.github/workflows/ci.yml'), 'utf8');
  const jobs = workflow
    .slice(workflow.indexOf('\njobs:\n'))
    .split(/\n(?= {2}[\w-]+:\n)/)
    .slice(1);
  const waiting = jobs.filter((job) => /^ {4}needs:/m.test(job));
  expect(waiting.length).toBeGreaterThan(5);
  expect(waiting.filter((job) => !/^ {4}if: .*!cancelled\(\)/m.test(job))).toEqual([]);
});
