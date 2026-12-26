#!/usr/bin/env node
/**
 * Whether the end-to-end test of examples/next has passed on the files it reads. ci.yml uploads an artifact named by
 * a hash of them once every shard passed, and skips the shards when there is one:
 *
 *     node scripts/ci/next-inputs.ts
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';

/**
 * What the test cannot read. Everything else counts, also a path nobody thought of. `examples/next/test/` does: `next
 * build` type-checks it. A module of the test that names a path in here fails `packages/cli/test/ci-next-inputs.test.ts`.
 */
const NOT_READ: readonly RegExp[] = [
  /^(docs|skills|\.changeset)\//,
  /\.md$/,
  /^packages\/[^/]+\/(test|bench)\//,
  /^packages\/library-oracle\//,
  /^examples\/(?!next\/)/,
  /^\.github\/workflows\/(?!ci\.yml$)/,
];

export const isRead = (file: string) => !NOT_READ.some((pattern) => pattern.test(file));

/** A hash of the files that count, from what `git ls-tree -r` prints: a mode, a type, an object and a path each. */
export function keyOf(tree: string): string {
  const files = tree.split('\n').filter((line) => line && isRead(line.slice(line.indexOf('\t') + 1)));
  return createHash('sha256').update(files.join('\n')).digest('hex').slice(0, 32);
}

export interface Artifact {
  name: string;
  expired: boolean;
  workflow_run: { repository_id: number; head_repository_id: number } | null;
}

/** Whether an artifact is this repository's own word: the pull request of a fork can upload one of any name. */
export const isOurs = ({ expired, workflow_run }: Artifact) =>
  !expired && workflow_run !== null && workflow_run.head_repository_id === workflow_run.repository_id;

if (import.meta.main) {
  const name = `next-passed-${keyOf(execFileSync('git', ['-c', 'core.quotePath=false', 'ls-tree', '-r', 'HEAD'], { encoding: 'utf8', maxBuffer: 2 ** 28 }))}`;
  // The name first: when the look fails, the shards run and can still say that they passed.
  const output = (line: string) => {
    console.log(line);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`);
  };
  output(`name=${name}`);
  const { artifacts } = JSON.parse(
    execFileSync('gh', ['api', `repos/{owner}/{repo}/actions/artifacts?name=${name}`], { encoding: 'utf8' }),
  ) as { artifacts: Artifact[] };
  output(`passed=${artifacts.some(isOurs)}`);
}
