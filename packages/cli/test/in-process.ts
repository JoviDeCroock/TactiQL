/**
 * The built CLI's entry (`main`) run in this process, as `node bin/tactiql.js ...args` would run
 * in a directory: what it prints and its exit code, without starting Node and loading the
 * compiler again for each command.
 */
import { format } from 'node:util';
import { Compiler } from '@tactiql/compiler';
import { main, useCompilerPool } from '../dist/index.js';

export interface Run {
  status: number;
  stdout: string;
  stderr: string;
}

/** The run under way of those that replace the process's console (see `oneAtATime`). */
let running: Promise<unknown> = Promise.resolve();

/**
 * Runs `run` once the run before it ended: for a run that replaces the process's console to capture what it prints. A run a
 * test left going (it timed out, and Vitest does not stop what it awaited) would otherwise print into the next run's
 * capture, and put back the console under it, so the next test would read the other's report as its own.
 */
export function oneAtATime<T>(run: () => Promise<T>): Promise<T> {
  const next = running.then(run);
  running = next.catch(() => undefined);
  return next;
}

/** Runs `tactiql ...args` in `cwd`, capturing stdout, stderr and the exit code (one run at a time, see `oneAtATime`). */
export function runCli(cwd: string, args: string[]): Promise<Run> {
  return oneAtATime(() => runAlone(cwd, args));
}

/** `runCli` for a caller that holds the turn itself (`oneAtATime`). */
export async function runAlone(cwd: string, args: string[]): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const saved = {
    log: console.log,
    error: console.error,
    warn: console.warn,
    write: process.stdout.write,
    exitCode: process.exitCode,
    color: process.env.NO_COLOR,
  };
  console.log = (...values: unknown[]) => void out.push(`${format(...values)}\n`);
  console.error = console.warn = (...values: unknown[]) => void err.push(`${format(...values)}\n`);
  process.stdout.write = ((chunk: string | Uint8Array) => (
    out.push(String(chunk)),
    true
  )) as typeof process.stdout.write;
  process.env.NO_COLOR = '1';
  process.exitCode = undefined;
  try {
    await main([...args, '--cwd', cwd]);
    return { status: Number(process.exitCode ?? 0), stdout: out.join(''), stderr: err.join('') };
  } finally {
    console.log = saved.log;
    console.error = saved.error;
    console.warn = saved.warn;
    process.stdout.write = saved.write;
    process.exitCode = saved.exitCode;
    if (saved.color === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = saved.color;
  }
}

/**
 * Keeps one compiler per project root between the commands `runCli` runs, as a watch session
 * does: for projects whose files do not change between those commands. `close()` ends them all.
 */
export function shareCompilers(): { get(root: string): Compiler | undefined; close(): void } {
  const compilers = new Map<string, Compiler>();
  useCompilerPool({
    take: async (resolved) => {
      let compiler = compilers.get(resolved.root);
      if (!compiler) compilers.set(resolved.root, (compiler = await Compiler.create(resolved)));
      return compiler;
    },
    give: () => {},
  });
  return {
    get: (root) => compilers.get(root),
    close: () => {
      for (const compiler of compilers.values()) compiler.close();
      compilers.clear();
    },
  };
}
