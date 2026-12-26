/**
 * The plugin in a Vitest project with the module cache on disk (`fsModuleCache`), run in
 * child processes: a module's compiled output depends on other modules (a definition's
 * document holds what its readers read, a component's the fragments of its children), so
 * neither the cache between runs nor watch mode may serve a module compiled before such
 * a change. Runs the built plugin (`dist`), like Vitest users do.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit, lookUntil } from '../../../vitest.shared.ts';
import { pollingEnv } from './watching.ts';

const here = dirname(fileURLToPath(import.meta.url));
// Inside the package, so the project resolves `@tactiql/vite-plugin`, the runtime and Vitest.
const scratch = join(here, '.scratch', `vitest-${process.pid}`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const vitest = join(dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');

/** A copy of the project. */
function project(name: string): string {
  const root = join(scratch, name);
  mkdirSync(scratch, { recursive: true });
  cpSync(join(here, 'vitest-fixture'), root, { recursive: true });
  return root;
}

/** The environment of a Vitest of its own, not a worker of this one. */
function environment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env))
    if (!/^(VITEST|TEST|NODE_ENV$|FORCE_COLOR$)/.test(key)) env[key] = value;
  return { ...env, ...pollingEnv, NO_COLOR: '1', CI: '1' };
}

/** The lines a spec of the project appended, one per run of it. */
function log(root: string, name: 'reads' | 'name'): unknown[] {
  const file = join(root, `${name}.log`);
  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .slice(0, -1)
        .map((line) => JSON.parse(line))
    : [];
}

function edit(root: string, file: string, from: string, to: string): void {
  const path = join(root, 'src', file);
  const text = readFileSync(path, 'utf8');
  expect(text).toContain(from);
  writeFileSync(path, text.replace(from, to));
}

/** `vitest run` in a process of its own: what the cache on disk carries over is all it shares with the last one. */
function run(root: string): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, [vitest, 'run'], { cwd: root, env: environment(), encoding: 'utf8' });
  return { status: result.status, output: result.stdout + result.stderr };
}

async function until(condition: () => boolean, what: () => string): Promise<void> {
  if (!(await lookUntil(condition, (seen) => seen, { timeout: 90_000, every: 50 })))
    throw new Error(`Timed out waiting for ${what()}`);
}

/**
 * The lines without repeats. A file event of the copy, made just before Vitest started,
 * can reach its watcher late and run the tests once more with the same output.
 */
const distinct = (lines: unknown[]) =>
  lines.filter((line, index) => index === 0 || JSON.stringify(line) !== JSON.stringify(lines[index - 1]));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const ada = { contact: 'Ada', card: 'u1 [Ada]' };
const contactEmail = { contact: 'ada@example.com', card: 'u1 [Ada]' };
const allEmail = { contact: 'ada@example.com', card: 'u1 [ada@example.com]' };

describe('vitest with the module cache on disk', () => {
  it(
    'compiles a definition and a parent again in the next run when a reader or a child changes',
    () => {
      const root = project('runs');
      const first = run(root);
      expect(first.status, first.output).toBe(0);
      expect(existsSync(join(root, '.vitest-cache'))).toBe(true);

      // A reader reads another field: the definition's document has it, its source is the same.
      edit(root, 'contact.ts', 'return user?.name;', 'return user?.email;');
      const second = run(root);
      expect(second.status, second.output).toBe(0);
      // The child reads another field: the query of its parent spreads it.
      edit(root, 'badge.ts', '${user.name}', '${user.email}');
      const third = run(root);
      expect(third.status, third.output).toBe(0);
      // Nothing changed: the run is the same, from the cache.
      const fourth = run(root);
      expect(fourth.status, fourth.output).toBe(0);

      expect(log(root, 'reads')).toEqual([ada, contactEmail, allEmail, allEmail]);
      expect(log(root, 'name')).toEqual([
        { name: 'Ada', email: false },
        { name: 'Ada', email: true },
        { name: 'Ada', email: true },
        { name: 'Ada', email: true },
      ]);
    },
    compileLimit(4),
  );

  it(
    'reruns, in watch mode, the tests of the modules whose output a change changes, with that output',
    async () => {
      const root = project('watch');
      let output = '';
      const child: ChildProcess = spawn(process.execPath, [vitest, '--watch'], {
        cwd: root,
        env: environment(),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.stdout!.on('data', (chunk) => void (output += chunk));
      child.stderr!.on('data', (chunk) => void (output += chunk));
      // Each edit waits for its output, not for a count of runs: a late file event runs the tests once more.
      const shows = (reads: unknown, name?: unknown) => () =>
        same(log(root, 'reads').at(-1), reads) && (!name || same(log(root, 'name').at(-1), name));
      const what = (step: string) => () =>
        `${step}: ${JSON.stringify({ reads: log(root, 'reads'), name: log(root, 'name') })}\n${output}`;
      try {
        await until(shows(ada, { name: 'Ada', email: false }), what('the first run'));
        edit(root, 'contact.ts', 'return user?.name;', 'return user?.email;');
        // `name.spec.ts` imports the definition and another reader, not the edited one.
        await until(shows(contactEmail, { name: 'Ada', email: true }), what('the run after contact.ts'));
        edit(root, 'badge.ts', '${user.name}', '${user.email}');
        await until(shows(allEmail), what('the run after badge.ts'));
      } finally {
        child.kill();
      }
      // No run after an edit shows what was before it.
      expect(distinct(log(root, 'reads'))).toEqual([ada, contactEmail, allEmail]);
      expect(distinct(log(root, 'name'))).toEqual([
        { name: 'Ada', email: false },
        { name: 'Ada', email: true },
      ]);
    },
    compileLimit(2),
  );
});
