#!/usr/bin/env node
/**
 * When a run of the edit matrix would repeat one. `pnpm test:matrix:ci` asks `unchangedSince`; the nightly run of
 * matrix.yml runs this file, which says whether the matrix has anything new to compile:
 *
 *     node scripts/ci/matrix.ts
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface MatrixRun {
  headSha: string;
  url: string;
}

const isBelow = (commit: string) =>
  spawnSync('git', ['merge-base', '--is-ancestor', commit, 'HEAD'], { stdio: 'ignore' }).status === 0;

/** What the edit matrix has to run for since `commit`: `matrixReason` of test-changed.mjs, one per line. */
const reasonsSince = (commit: string) =>
  execFileSync('node', [fileURLToPath(new URL('../test-changed.mjs', import.meta.url)), '--matrix', commit], {
    encoding: 'utf8',
  }).trim();

/**
 * What the matrix compiles and compiles with. The nightly run goes by this and not by `reasonsSince`, which names only the
 * code that decides what an edit compiles again: it is there to find what that misses.
 */
const COMPILED = [
  'packages/compiler',
  'packages/unplugin/src',
  'packages/vite-plugin/src',
  'packages/next/src',
  'pnpm-lock.yaml',
  'vitest.shared.ts',
  'vitest.matrix.config.ts',
  '.github/workflows/matrix.yml',
];
const filesSince = (commit: string) =>
  execFileSync('git', ['diff', '--name-only', commit, 'HEAD', '--', ...COMPILED], {
    cwd: fileURLToPath(new URL('../../', import.meta.url)),
    encoding: 'utf8',
  }).trim();

const greenRuns = (): MatrixRun[] =>
  JSON.parse(
    execFileSync(
      'gh',
      ['run', 'list', '--workflow', 'matrix.yml', '--status', 'success', '--limit', '50', '--json', 'headSha,url'],
      { encoding: 'utf8' },
    ),
  ) as MatrixRun[];

/**
 * The run in which the matrix passed on the commit here or one below it, when no change since then is one the matrix
 * is for. The newest such run alone is asked about: an older one has at least the same changes above it.
 */
export function unchangedSince(
  runs: readonly MatrixRun[] = greenRuns(),
  below: (commit: string) => boolean = isBelow,
  reasons: (commit: string) => string = reasonsSince,
): MatrixRun | undefined {
  const green = runs.find(({ headSha }) => below(headSha));
  return green && !reasons(green.headSha) ? green : undefined;
}

if (import.meta.main) {
  const green = unchangedSince(greenRuns(), isBelow, filesSince);
  console.log(
    green ? `Nothing changed since the matrix passed: ${green.url}` : 'The matrix has something new to compile',
  );
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${!green}\n`);
}
