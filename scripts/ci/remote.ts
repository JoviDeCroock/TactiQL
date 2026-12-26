#!/usr/bin/env node
/**
 * `pnpm test:ci`: every check of CI, for the commit checked out here, without a pull request. It pushes the
 * commit to a branch `ci/<commit>`, says how each job ends as it does, and removes the branch.
 * A run of this commit that is going or has ended is shown in place of a new one, and so is the run of a pull request
 * opened meanwhile; `pnpm test:ci --again` runs it again.
 * `pnpm test:matrix:ci` does the same with a branch `matrix/<commit>`, on which the edit matrix runs (matrix.yml).
 *
 * The matrix takes over three hours of runners, so it stops when nothing the matrix is for changed since the last commit
 * it passed on; `pnpm test:matrix:ci --anyway` runs it.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { type CommitRun, runsOf, runToFollow } from './passed.ts';

const run = (command: string, ...args: string[]) =>
  execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 2 ** 30 }).trim();
interface Run {
  databaseId: number;
  url: string;
}
interface Job {
  databaseId: number;
  name: string;
  status: string;
  conclusion: string;
  startedAt: string;
  completedAt: string;
}

if (run('git', 'status', '--porcelain', '--untracked-files=no'))
  throw new Error('CI tests a commit, and files here have changes that are not in one. Commit them first.');
const commit = run('git', 'rev-parse', 'HEAD');
const flags = process.argv.slice(2);
const checks = flags.find((flag) => !flag.startsWith('--')) ?? 'ci';
const branch = `${checks}/${commit.slice(0, 12)}`;
const runs = () => JSON.parse(run('gh', 'run', 'list', '--branch', branch, '--json', 'databaseId,url')) as Run[];

if (checks === 'matrix' && !flags.includes('--anyway')) {
  const { unchangedSince } = await import('./matrix.ts');
  const green = unchangedSince();
  if (green) {
    console.log(`The edit matrix passed on ${green.headSha.slice(0, 12)}, and nothing it is for changed since:
  ${green.url}
pnpm test:matrix:ci --anyway runs it all the same.`);
    process.exit();
  }
}

/** The part of a job's log that says why it failed: Vitest's report of its failures, else how the log ends. */
function reasonOf(log: string): string {
  // Each line starts with the job, the step and the time.
  const lines = log.split('\n').map((line) => line.replace(/^[^\t]*\t[^\t]*\t\S+ /, ''));
  const report = lines.findIndex((line) => /Failed (Tests|Suites) \d|Unhandled Errors/.test(line));
  return lines.slice(report < 0 ? -80 : report).join('\n');
}

/**
 * Says how each job of a run ends as it does, and why the failed ones did. Whether all succeeded. `other` looks for a run
 * that makes this one a repeat: this one is then cancelled, and that one followed.
 */
async function follow(id: number, other?: () => CommitRun | undefined): Promise<boolean> {
  const said = new Set<number>();
  const failed: Job[] = [];
  let unanswered = 0;
  for (;;) {
    let answer: string;
    try {
      answer = run('gh', 'run', 'view', String(id), '--json', 'status,conclusion,jobs');
      unanswered = 0;
    } catch (error) {
      // GitHub not answering says nothing of the run: asked again for five minutes.
      if (++unanswered > 10) throw error;
      await wait(30_000);
      continue;
    }
    const { status, conclusion, jobs } = JSON.parse(answer) as { status: string; conclusion: string; jobs: Job[] };
    for (const job of jobs) {
      if (job.status !== 'completed' || said.has(job.databaseId)) continue;
      said.add(job.databaseId);
      if (job.conclusion === 'skipped') continue;
      const seconds = Math.round((Date.parse(job.completedAt) - Date.parse(job.startedAt)) / 1000);
      console.log(`${job.conclusion === 'success' ? '✓' : '×'} ${job.name} (${seconds} s)`);
      if (job.conclusion !== 'success') failed.push(job);
    }
    if (status === 'completed') {
      for (const job of failed) {
        console.log(
          `\n${job.name}:\n${reasonOf(run('gh', 'run', 'view', '--job', String(job.databaseId), '--log-failed'))}`,
        );
      }
      return conclusion === 'success';
    }
    await wait(10_000);
    const pull = other?.();
    if (pull) {
      run('gh', 'run', 'cancel', String(id));
      console.log(`A pull request runs the same: ${pull.html_url}\n`);
      return follow(pull.id);
    }
  }
}

// With all of main below this commit, a pull request's merge with main is the commit's own tree.
const merged = () =>
  spawnSync('git', ['fetch', '--quiet', 'origin', 'main'], { stdio: 'inherit' }).status === 0 &&
  spawnSync('git', ['merge-base', '--is-ancestor', 'origin/main', 'HEAD']).status === 0;
const pullRequestRun = () => {
  const pulls = runsOf(commit).filter(({ event }) => event === 'pull_request');
  return pulls.length ? runToFollow(pulls, merged()) : undefined;
};

/** Runs the checks on a branch of their own. */
async function start(): Promise<boolean> {
  const before = new Set(runs().map(({ databaseId }) => databaseId));
  run('git', 'push', '--quiet', '--force', 'origin', `HEAD:refs/heads/${branch}`);
  const remove = () => void spawnSync('git', ['push', '--quiet', 'origin', '--delete', branch], { stdio: 'inherit' });
  let id: number | undefined;
  process.on('SIGINT', () => {
    if (id) spawnSync('gh', ['run', 'cancel', String(id)], { stdio: 'inherit' });
    remove();
    process.exit(130);
  });
  try {
    let found: Run | undefined;
    for (let looks = 0; !found; looks++) {
      if (looks === 30) throw new Error(`GitHub started no run for ${branch}`);
      await wait(2_000);
      found = runs().find(({ databaseId }) => !before.has(databaseId));
    }
    id = found.databaseId;
    console.log(`${found.url}\n`);
    return await follow(id, flags.includes('--again') || checks !== 'ci' ? undefined : pullRequestRun);
  } finally {
    remove();
  }
}

const before = checks === 'ci' && !flags.includes('--again') ? runToFollow(runsOf(commit), merged()) : undefined;
if (before)
  console.log(
    `CI ${before.status === 'completed' ? 'ran' : 'is running'} for this commit (--again runs it again):\n${before.html_url}\n`,
  );
process.exitCode = (await (before ? follow(before.id) : start())) ? 0 : 1;
