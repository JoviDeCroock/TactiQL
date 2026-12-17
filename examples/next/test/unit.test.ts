/**
 * The app's own tests (`test/*.test.tsx`, compiled by the tactiql Vite plugin as an app's
 * Vitest setup compiles them, `vitest.unit.config.ts`): server components and a server
 * action on connect(mockClient()), client components on <Provider value={mockClient()}>.
 * They are part of the TypeScript project, as an app's tests are.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * What an end-to-end run killed before its cleanup leaves (`pnpm test:e2e` writes its routes
 * into src/app): a module that reads the author of every todo of `allTodos`, as one of its
 * routes does. The app's own operation then selects `author`, which the tests' fixtures leave out.
 */
const LEFTOVER = 'src/app/e2e/unit-leftover/Todos.tsx';
const leftover = `'use client';
import { startQuery } from '../../../graphql';
import { allTodos } from '../../../queries';

export function Todos() {
  const todos = startQuery(allTodos);
  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text} by {todo.author.name}</li>)}</ul>;
}
`;

it('passes, run by Vitest with the tactiql plugin, with what an interrupted end-to-end run left in src/app', () => {
  const made = !existsSync(join(root, dirname(dirname(LEFTOVER))));
  mkdirSync(dirname(join(root, LEFTOVER)), { recursive: true });
  writeFileSync(join(root, LEFTOVER), leftover);
  try {
    run();
  } finally {
    rmSync(join(root, made ? dirname(dirname(LEFTOVER)) : dirname(LEFTOVER)), { recursive: true, force: true });
  }
});

function run(): void {
  const vitest = join(dirname(createRequire(join(root, 'package.json')).resolve('vitest/package.json')), 'vitest.mjs');
  const result = spawnSync(process.execPath, [vitest, 'run', '--config', 'vitest.unit.config.ts'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'test', VITEST: undefined, VITEST_POOL_ID: undefined, VITEST_WORKER_ID: undefined },
  });
  const output = `${result.stdout}\n${result.stderr}`;
  expect(output, output).toMatch(/Tests\s+20 passed \(20\)/);
  expect(result.status).toBe(0);
}
