#!/usr/bin/env node
/**
 * Whether every check of CI has passed for a commit already: `pnpm test:ci` ran them on a branch `ci/<commit>`, or a
 * pull request did, before the commit was pushed to main. The job `tested` of ci.yml asks it, and main then runs nothing again.
 *
 *     node scripts/ci/passed.ts <commit>
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

export interface CommitRun {
  id: number;
  html_url: string;
  event: string;
  head_branch: string;
  head_sha: string;
  status: string;
  conclusion: string | null;
  created_at: string;
  /** The pull requests with this commit as their head (`runsOf`: GitHub's own list leaves out a closed one). */
  pull_requests?: readonly { base: { ref: string } }[];
}
export interface RunJob {
  name: string;
  conclusion: string | null;
}

/** The job that asks, as ci.yml names it. It runs on main only, so a run on another branch has it as skipped. */
const ASKS = 'Tested before';

/** The shards of Next.js and the job after them. A run skips them only when they passed on the same files (next-inputs.ts). */
const NEXT = /^Next\.js (?!inputs$)/;

/** How long a run counts. The runners' image, Node.js 22.x and npm change without a commit here. */
const HOURS = 24;

/** Whether a run is of a pull request into main, not one stacked on another branch: that one tested a merge with its base. */
const intoMain = ({ event, pull_requests }: CommitRun) =>
  event === 'pull_request' && !!pull_requests?.some(({ base }) => base.ref === 'main');

const isRecent = ({ created_at }: CommitRun, now: number) => now - Date.parse(created_at) < HOURS * 3_600_000;

/**
 * Whether a run says that a commit is good, asked for a commit that is on main. Every job must have succeeded, or be
 * one of Next.js's that had passed already: the conclusion of a run is also `success` when jobs were skipped. The run
 * of a pull request into main counts too. It tests a merge with main, but the main of that time is below a commit that
 * main now has, so the merge was the commit's own tree.
 */
export function saysGreen(run: CommitRun, jobs: readonly RunJob[], commit: string, now = Date.now()): boolean {
  const checks = jobs.filter(({ name }) => name !== ASKS);
  return (
    run.head_sha === commit &&
    ((run.event === 'push' && run.head_branch.startsWith('ci/')) || intoMain(run)) &&
    run.conclusion === 'success' &&
    isRecent(run, now) &&
    checks.length > 0 &&
    checks.every(({ name, conclusion }) => conclusion === 'success' || (conclusion === 'skipped' && NEXT.test(name)))
  );
}

/**
 * The run that `pnpm test:ci` would repeat for a commit: one that is going or ended by itself in the last day, of a
 * branch of ci/, or of a pull request into main when `merged` says that its merge with main is the commit's own tree.
 * The newest first in `runs`.
 */
export const runToFollow = (runs: readonly CommitRun[], merged: boolean, now = Date.now()): CommitRun | undefined =>
  runs.find(
    (run) =>
      ((run.event === 'push' && run.head_branch.startsWith('ci/')) || (merged && intoMain(run))) &&
      (run.status !== 'completed' ||
        ((run.conclusion === 'success' || run.conclusion === 'failure') && isRecent(run, now))),
  );

const ask = (path: string) =>
  JSON.parse(execFileSync('gh', ['api', `repos/{owner}/{repo}/${path}`], { encoding: 'utf8' })) as unknown;

/**
 * The runs of ci.yml for a commit, the newest first. A push of the commit to main closes its pull request, and GitHub then
 * lists none with its runs: the commit's own list still has it.
 */
export function runsOf(commit: string, get: (path: string) => unknown = ask): CommitRun[] {
  const { workflow_runs } = get(`actions/workflows/ci.yml/runs?head_sha=${commit}&per_page=100`) as {
    workflow_runs: CommitRun[];
  };
  if (!workflow_runs.some(({ event }) => event === 'pull_request')) return workflow_runs;
  const pulls = get(`commits/${commit}/pulls`) as { head: { sha: string }; base: { ref: string } }[];
  const pull_requests = pulls.filter(({ head }) => head.sha === commit);
  return workflow_runs.map((run) => (run.event === 'pull_request' ? { ...run, pull_requests } : run));
}

export const jobsOf = (run: CommitRun) => (ask(`actions/runs/${run.id}/jobs?per_page=100`) as { jobs: RunJob[] }).jobs;

if (import.meta.main) {
  const commit = process.argv[2]!;
  const green = runsOf(commit).find((run) => run.conclusion === 'success' && saysGreen(run, jobsOf(run), commit));
  console.log(green ? `Every check passed for ${commit}: ${green.html_url}` : `No green run for ${commit}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `green=${Boolean(green)}\n`);
}
