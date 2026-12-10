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
import { compileLimit } from '../../../vitest.shared.ts';

const here = dirname(fileURLToPath(import.meta.url));
// Inside the package, so the project resolves `@nogql/vite-plugin`, the runtime and Vitest.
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
  for (const [key, value] of Object.entries(process.env)) if (!/^(VITEST|TEST|NODE_ENV$|FORCE_COLOR$)/.test(key)) env[key] = value;
  return { ...env, NO_COLOR: '1', CI: '1' };
}

/** The lines a spec of the project appended, one per run of it. */
function log(root: string, name: 'reads' | 'name'): unknown[] {
  const file = join(root, `${name}.log`);
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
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
  for (const started = Date.now(); !condition();) {
    if (Date.now() - started > 90_000) throw new Error(`Timed out waiting for ${what()}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const ada = { contact: 'Ada', card: 'u1 [Ada]' };
const contactEmail = { contact: 'ada@example.com', card: 'u1 [Ada]' };
const allEmail = { contact: 'ada@example.com', card: 'u1 [ada@example.com]' };

describe('vitest with the module cache on disk', () => {
  it('compiles a definition and a parent again in the next run when a reader or a child changes', () => {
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
  }, compileLimit(4));

  it('reruns, in watch mode, the tests of the modules whose output a change changes, with that output', async () => {
    const root = project('watch');
    let output = '';
    const child: ChildProcess = spawn(process.execPath, [vitest, '--watch'], { cwd: root, env: environment(), stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout!.on('data', (chunk) => void (output += chunk));
    child.stderr!.on('data', (chunk) => void (output += chunk));
    const runs = (count: number) => until(() => log(root, 'reads').length >= count && log(root, 'name').length >= count, () => `run ${count}:\n${output}`);
    try {
      await runs(1);
      edit(root, 'contact.ts', 'return user?.name;', 'return user?.email;');
      // `name.spec.ts` imports the definition and another reader, not the edited one.
      await runs(2);
      edit(root, 'badge.ts', '${user.name}', '${user.email}');
      await until(() => log(root, 'reads').length >= 3, () => `run 3:\n${output}`);
    } finally {
      child.kill();
    }
    expect(log(root, 'reads')).toEqual([ada, contactEmail, allEmail]);
    expect(log(root, 'name').slice(0, 2)).toEqual([{ name: 'Ada', email: false }, { name: 'Ada', email: true }]);
  }, compileLimit(2));
});
