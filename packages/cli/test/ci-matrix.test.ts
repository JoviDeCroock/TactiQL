/** When `pnpm test:matrix:ci` runs nothing (scripts/ci/matrix.ts): the matrix passed, and no change since is one it is for. */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { unchangedSince } from '../../../scripts/ci/matrix.ts';

// The newest first, as gh lists them.
const runs = ['elsewhere', 'newer', 'older'].map((headSha) => ({ headSha, url: `https://github.com/${headSha}` }));
const below = (commit: string) => commit !== 'elsewhere';

describe('the run that a run of the matrix would repeat', () => {
  it('is the newest below this commit, not one of another branch', () => {
    expect(unchangedSince(runs, below, () => '')).toBe(runs[1]);
  });

  it('is none when a change since the newest is one the matrix is for', () => {
    expect(unchangedSince(runs, below, (commit) => (commit === 'newer' ? 'build.ts' : ''))).toBeUndefined();
  });

  it('is none when the matrix passed on nothing below', () => {
    expect(
      unchangedSince(
        runs,
        () => false,
        () => '',
      ),
    ).toBeUndefined();
  });
});

it('asks test-changed.mjs for the reasons alone', () => {
  const reasons = (changed: string) =>
    execFileSync(
      'node',
      [join(import.meta.dirname, '../../../scripts/test-changed.mjs'), '--matrix', `--changed=${changed}`],
      {
        encoding: 'utf8',
      },
    );
  expect(reasons('docs/guide/later.md,packages/compiler/src/build/session.ts')).toBe(
    'packages/compiler/src/build/session.ts\n',
  );
  expect(reasons('docs/guide/later.md')).toBe('');
});
