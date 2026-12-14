/**
 * `pnpm test:changed` (scripts/test-changed.mjs): the tests it names for changed files, given
 * with `--changed=` in place of git's. A test that reads a source module as text by its path
 * (it imports nothing of it, so `vitest related` cannot see it) is named for a change to it.
 */
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const script = join(repo, 'scripts', 'test-changed.mjs');

const run = (...args: string[]) => {
  const result = spawnSync(process.execPath, [script, ...args], { cwd: repo, encoding: 'utf8' });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
};
/** The tests `--list` names for the files, each with its reason. */
const named = (...files: string[]) =>
  run('--list', `--changed=${files.join(',')}`).split('\n').map((line) => /^ {2}(\S+\.test\.ts) {2}\((.*)\)$/.exec(line)).filter((match) => match !== null).map(([, test, why]) => [test, why]);

describe('test-changed', () => {
  it('names the tests that read a source module by its path: SOUNDNESS.md\'s tables of analyze.ts, and fields.test.ts of link.ts', () => {
    expect(named('packages/compiler/src/analyze.ts')).toEqual(expect.arrayContaining([
      ['packages/compiler/test/foreignReads.test.ts', 'reads packages/compiler/src/analyze.ts by its path'],
      ['packages/compiler/test/soundnessSites.test.ts', 'reads packages/compiler/src/analyze.ts by its path'],
    ]));
    expect(named('packages/compiler/src/link.ts')).toEqual(expect.arrayContaining([
      ['packages/compiler/test/fields.test.ts', 'reads packages/compiler/src/link.ts by its path'],
    ]));
    // Not every test of the package: one that names no module of its src directory is left to `vitest related`.
    expect(named('packages/compiler/src/analyze.ts').map(([test]) => test)).not.toContain('packages/compiler/test/fixtures.test.ts');
  });

  it('names its own test for a change to the script', () => {
    expect(named('scripts/test-changed.mjs')).toContainEqual(['packages/cli/test/test-changed.test.ts', 'runs this script']);
  });
});
