/** How the CLI's tests run it: on the compiler fixture's app with a compiler kept between commands, or on a project of their own. */
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Compiler } from '@tactiql/compiler';
import { afterAll } from 'vitest';
import { useCompilerPool } from '../dist/index.js';
import { linkRuntime } from '../../compiler/test/projectRuntime.ts';
import { oneAtATime, runAlone } from './in-process.ts';

export const here = dirname(fileURLToPath(import.meta.url));
export const bin = join(here, '..', 'bin', 'tactiql.js');
export const fixture = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'app');
export const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-cli-')));
export const config = join(scratch, 'tactiql.config.json');
writeFileSync(config, JSON.stringify({ root: fixture, schema: 'schema.graphql', backend: 'typescript' }));

/**
 * Commands run in this process, on the built CLI's entry (`main`). On the fixtures, with one
 * compiler per config kept between them: the projects they run in do not change while
 * these tests run. A test that writes files runs each command on a copy with a compiler of its
 * own, closed after it, as a process of its own would (`tactiqlIn`). The tests of what crosses
 * the process boundary run the CLI in a process of its own (`tactiqlProcess`: the exit code,
 * stdout as one JSON document, stderr). TACTIQL_CLI_TEST_PROCESS=1 runs every command in a
 * process of its own, as before; TACTIQL_CLI_TEST_LOG=<file> appends what each printed there,
 * to compare the two.
 */
export const inProcess = process.env.TACTIQL_CLI_TEST_PROCESS !== '1';
const compilers = new Map<string, Compiler>();
/** Whether the command running has a compiler of its own (`tactiqlIn`). */
let ownCompiler = false;
useCompilerPool({
  take: async (resolved) => {
    if (ownCompiler) return Compiler.create(resolved);
    const key = JSON.stringify(resolved);
    let compiler = compilers.get(key);
    if (!compiler) compilers.set(key, (compiler = await Compiler.create(resolved)));
    return compiler;
  },
  give: (compiler) => {
    if (ownCompiler) compiler.close();
  },
});

afterAll(() => {
  for (const compiler of compilers.values()) compiler.close();
  rmSync(scratch, { recursive: true, force: true });
});

export interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Runs the CLI's entry here, in a directory, as `node bin/tactiql.js ...args` would there, capturing what it prints and its exit code;
 * on a compiler of its own with `own`.
 */
export function runHere(cwd: string, args: string[], own = false): Promise<Run> {
  return oneAtATime(async () => {
    ownCompiler = own;
    try {
      return await runAlone(cwd, args);
    } finally {
      ownCompiler = false;
    }
  });
}

/** Runs the built CLI in a process of its own, in a directory. */
export function runProcess(cwd: string, args: string[]): Run {
  const result = spawnSync(process.execPath, [bin, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
    // The diagnostics of the whole fixture app as JSON are over Node's default of 1 MB, at which the child is stopped.
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** With --json, stdout must be exactly one JSON document. */
export function answer(args: string[], result: Run) {
  if (process.env.TACTIQL_CLI_TEST_LOG) {
    // Durations differ from run to run.
    const steady = (text: string) =>
      text.replace(/"durationMs": \d+/g, '"durationMs": 0').replace(/ in \d+ms/g, ' in 0ms');
    appendFileSync(
      process.env.TACTIQL_CLI_TEST_LOG,
      `${JSON.stringify({ args, status: result.status, stdout: steady(result.stdout), stderr: steady(result.stderr) })}\n`,
    );
  }
  return { ...result, json: args.includes('--json') ? JSON.parse(result.stdout) : undefined };
}

/** Runs the CLI in the fixture, with its config. */
export async function tactiql(...args: string[]) {
  const full = [...args, '--config', config];
  return answer(full, inProcess ? await runHere(fixture, full) : runProcess(fixture, full));
}

/** Runs the built CLI in the fixture, with its config, in a process of its own: for what crosses the process boundary. */
export function tactiqlProcess(...args: string[]) {
  const full = [...args, '--config', config];
  return answer(full, runProcess(fixture, full));
}

/** Runs the CLI in a directory, without the fixture's config, on a compiler of its own: the test may change the project between commands. */
export async function tactiqlIn(cwd: string, ...args: string[]) {
  return answer(args, inProcess ? await runHere(cwd, args, true) : runProcess(cwd, args));
}

/** A copy of the project the bundler plugins are tested with, with a config; without its module with an error unless asked. */
export function project(name: string, config: object = { schema: 'schema.graphql' }, broken = false): string {
  const root = join(scratch, name);
  cpSync(join(here, '..', '..', 'unplugin', 'test', 'fixture'), root, {
    recursive: true,
    filter: (file) => broken || !file.endsWith('broken.ts'),
  });
  linkRuntime(root);
  writeFileSync(join(root, 'tactiql.config.json'), JSON.stringify(config));
  return root;
}
