/**
 * The app's own tests (`test/*.test.tsx`, compiled by the tactiql Vite plugin as an app's
 * Vitest setup compiles them, `vitest.unit.config.ts`): server components and a server
 * action on connect(mockClient()), client components on <Provider value={mockClient()}>.
 * They are part of the TypeScript project, as an app's tests are.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { expect, it } from 'vitest';
import { GENERATED } from '../e2e/generated';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * What an end-to-end run killed before its cleanup leaves (`pnpm test:e2e` writes its routes
 * into src/app): a module that reads the author of every todo of `allTodos`, as one of its
 * routes does. The app's own operation then selects `author`, which the tests' fixtures leave out.
 */
const LEFTOVER = `${GENERATED[0]}/unit-leftover/Todos.tsx`;
const leftover = `'use client';
import { startQuery } from '../../../graphql';
import { allTodos } from '../../../queries';

export function Todos() {
  const todos = startQuery(allTodos);
  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text} by {todo.author.name}</li>)}</ul>;
}
`;

/** Left out of the copy of the app: its packages (linked instead) and what builds and runs wrote. */
const LEFT_OUT = /^(node_modules|\.next|\.next-e2e-.*|\.tactiql|tsconfig\.dist-.*|tsconfig\.tsbuildinfo)$/;

it('passes, run by Vitest with the tactiql plugin, with what an interrupted end-to-end run left in src/app', () => {
  // In a copy of the app: the leftover is a module of src/app, which the app's other tests
  // compile at the same time (tsc, next build), so it is never written into the app itself.
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-next-unit-')));
  try {
    const copy = join(scratch, 'next');
    cpSync(root, copy, { recursive: true, filter: (path) => !LEFT_OUT.test(relative(root, path).split(sep)[0]!) });
    symlinkSync(join(root, 'node_modules'), join(copy, 'node_modules'));
    mkdirSync(dirname(join(copy, LEFTOVER)), { recursive: true });
    writeFileSync(join(copy, LEFTOVER), leftover);
    run(copy);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

/** A tsconfig's own entries (its `//` comments left out). */
const tsconfig = (file: string) => JSON.parse(readFileSync(join(root, file), 'utf8').split('\n').filter((line) => !line.trim().startsWith('//')).join('\n')) as { exclude?: string[] };

it("compiles without what the end-to-end test generates: tsconfig.unit.json is the app's project less e2e/generated.ts's list", () => {
  expect(tsconfig('tsconfig.unit.json').exclude).toEqual([...tsconfig('tsconfig.json').exclude!, ...GENERATED]);
});

it('git ignores what the end-to-end test generates', () => {
  // A directory by a file in it: git says nothing of a directory that does not exist.
  const paths = GENERATED.map((path) => (/\.[cm]?tsx?$/.test(path) ? path : `${path}/page.tsx`));
  const result = spawnSync('git', ['check-ignore', '--no-index', '--verbose', '--non-matching', ...paths], { cwd: root, encoding: 'utf8' });
  const unignored = result.stdout.split('\n').filter((line) => line.startsWith('::')).map((line) => line.slice(2).trim());
  expect(unignored).toEqual([]);
  expect(result.status).toBe(0);
});

/** The app's tests in `app`, by the app's Vitest. */
function run(app: string): void {
  const vitest = join(dirname(createRequire(join(root, 'package.json')).resolve('vitest/package.json')), 'vitest.mjs');
  const result = spawnSync(process.execPath, [vitest, 'run', '--config', 'vitest.unit.config.ts'], {
    cwd: app,
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'test', VITEST: undefined, VITEST_POOL_ID: undefined, VITEST_WORKER_ID: undefined },
  });
  const output = stripVTControlCharacters(`${result.stdout}\n${result.stderr}`);
  expect(output, output).toMatch(/Tests\s+17 passed \(17\)/);
  expect(result.status).toBe(0);
}
