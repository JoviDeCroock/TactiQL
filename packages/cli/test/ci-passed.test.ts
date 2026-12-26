/** When main skips CI because `pnpm test:ci` ran it (scripts/ci/passed.ts): never on less than a full green run. */
import { describe, expect, it } from 'vitest';
import { type CommitRun, type RunJob, saysGreen } from '../../../scripts/ci/passed.ts';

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

  it.each<[string, Partial<CommitRun>]>([
    ['of another commit', { head_sha: 'other' }],
    ['of a pull request, which tests a merge', { event: 'pull_request' }],
    ['of main, which may have skipped its jobs', { head_branch: 'main' }],
    ['that failed', { conclusion: 'failure' }],
    ['that has not ended', { status: 'in_progress', conclusion: null }],
    ['from the day before', { created_at: '2026-12-25T11:00:00Z' }],
  ])('is not one %s', (_, change) => expect(saysGreen({ ...run, ...change }, jobs, 'commit', now)).toBe(false));

  it.each<[string, RunJob[]]>([
    ['with a skipped check', [...jobs, { name: 'Next.js 1', conclusion: 'skipped' }]],
    ['with no check at all', jobs.slice(0, 1)],
  ])('is not one %s', (_, others) => expect(saysGreen(run, others, 'commit', now)).toBe(false));
});
