#!/usr/bin/env node
/**
 * `pnpm test:ci`: every check of CI, for the commit checked out here, without a pull request. It pushes the
 * commit to a branch `ci/<commit>`, says how each job ends as it does, and removes the branch.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';

const run = (command: string, ...args: string[]) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
interface Run { databaseId: number; url: string }
interface Job { databaseId: number; name: string; status: string; conclusion: string; startedAt: string; completedAt: string }

if (run('git', 'status', '--porcelain', '--untracked-files=no')) throw new Error('CI tests a commit, and files here have changes that are not in one. Commit them first.');
const commit = run('git', 'rev-parse', 'HEAD');
const branch = `ci/${commit.slice(0, 12)}`;
const runs = () => JSON.parse(run('gh', 'run', 'list', '--workflow', 'ci.yml', '--branch', branch, '--json', 'databaseId,url')) as Run[];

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
  const said = new Set<number>();
  const failed: Job[] = [];
  for (;;) {
    const { status, conclusion, jobs } = JSON.parse(run('gh', 'run', 'view', String(id), '--json', 'status,conclusion,jobs')) as { status: string; conclusion: string; jobs: Job[] };
    for (const job of jobs) {
      if (job.status !== 'completed' || said.has(job.databaseId)) continue;
      said.add(job.databaseId);
      const seconds = Math.round((Date.parse(job.completedAt) - Date.parse(job.startedAt)) / 1000);
      console.log(`${job.conclusion === 'success' ? '✓' : '×'} ${job.name} (${seconds} s)`);
      if (job.conclusion !== 'success') failed.push(job);
    }
    if (status === 'completed') {
      for (const job of failed) {
        console.log(`\n${job.name}:`);
        spawnSync('gh', ['run', 'view', '--job', String(job.databaseId), '--log-failed'], { stdio: 'inherit' });
      }
      process.exitCode = conclusion === 'success' ? 0 : 1;
      break;
    }
    await wait(10_000);
  }
} finally {
  remove();
}
