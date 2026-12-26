/** The Vitest fixture as the project of a test, also of the other bundlers' and Next.js's. */
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));

/** Copies the fixture to `root`: a definition, its readers, a parent and child. */
export function fixtureProject(root: string): string {
  // Named with its package: scripts/test-changed.mjs selects the tests of the other packages by this text.
  cpSync(join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture'), root, { recursive: true });
  return root;
}

export function edit(root: string, file: string, from: string, to: string): void {
  const path = join(root, file);
  const text = readFileSync(path, 'utf8');
  expect(text).toContain(from);
  writeFileSync(path, text.replace(from, to));
}

/** A module whose guard the query cannot keep: `user.handle === 'ada'` is query data. */
export const guarded = (marker: string, extra = '') =>
  [
    "import type { Client } from '@urql/core';",
    "import { badge } from './badge';",
    "import { connect } from './graphql';",
    `export const marker = '${marker}';`,
    'export async function guarded(client: Client) {',
    '  const user = await connect(client).query((query) => query.viewer);',
    "  return user && user.handle === 'ada' ? badge(user) : '';",
    '}',
    extra,
  ].join('\n');

/** What `guarded` takes as `extra`: a second function with such a guard. */
export const second = [
  'export async function other(client: Client) {',
  '  const user = await connect(client).query((query) => query.viewer);',
  "  return user && user.handle === 'bob' ? badge(user) : '';",
  '}',
  '',
].join('\n');
