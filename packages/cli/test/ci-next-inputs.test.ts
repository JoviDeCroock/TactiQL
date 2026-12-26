/** What the Next.js shards of CI are skipped by (scripts/ci/next-inputs.ts): a change they can see runs them. */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isOurs, isRead, keyOf } from '../../../scripts/ci/next-inputs.ts';

const root = join(import.meta.dirname, '../../..');
const line = (file: string, object = 'a') => `100644 blob ${object}\t${file}`;

describe('the files the Next.js shards read', () => {
  it.each([
    'packages/compiler/src/index.ts',
    'packages/next/package.json',
    'examples/next/src/api.ts',
    // `next build` type-checks it.
    'examples/next/test/unit.test.ts',
    'pnpm-lock.yaml',
    'vitest.shared.ts',
    '.github/workflows/ci.yml',
    'a-new-folder/file.ts',
  ])('count %s', (file) => {
    expect(keyOf(line(file, 'a'))).not.toBe(keyOf(line(file, 'b')));
  });

  it.each(['docs/guide/later.md', 'packages/compiler/test/scope.test.ts', 'examples/todos/src/App.tsx'])(
    'leave out %s',
    (file) => expect(keyOf(line(file, 'a'))).toBe(keyOf(line(file, 'b'))),
  );

  it('are all that the example and its test name', () => {
    // A script to run by hand, which no test starts.
    const byHand = 'examples/next/e2e/shapes-runtime.mjs';
    const files = execFileSync('git', ['ls-files', 'examples/next'], { cwd: root, encoding: 'utf8' })
      .split('\n')
      .filter((file) => /\.[cm]?[jt]sx?$/.test(file) && file !== byHand);
    expect(files.length).toBeGreaterThan(50);
    const named = files.flatMap((file) =>
      [
        ...readFileSync(join(root, file), 'utf8')
          .replaceAll(/\/\*[\s\S]*?\*\/|(?<=^|\s)\/\/.*/gm, '')
          // Not a path of a URL (`nextjs.org/docs/...`).
          .matchAll(/(?<!\w|\w\/)(?:packages|examples|docs|skills)\/[\w./-]+/g),
      ]
        .filter(([path]) => !isRead(path))
        .map(([path]) => `${file}: ${path}`),
    );
    expect(named).toEqual([]);
  });
});

it('takes no word from a fork, nor from an artifact that is gone', () => {
  const own = { name: 'n', expired: false, workflow_run: { repository_id: 1, head_repository_id: 1 } };
  expect(isOurs(own)).toBe(true);
  expect(isOurs({ ...own, workflow_run: { repository_id: 1, head_repository_id: 2 } })).toBe(false);
  expect(isOurs({ ...own, workflow_run: null })).toBe(false);
  expect(isOurs({ ...own, expired: true })).toBe(false);
});
