/**
 * How the tests watch files: by polling, not by the operating system's events. On macOS
 * those come from fseventsd, which the whole machine shares: with other processes writing
 * many files it reported no edit for seconds (a watch test of 10 s took 95), and the
 * watchers drop some on top (Rollup's chokidar drops an FSEvents change within 50 ms of the
 * last one of the file, and the events of a stream fseventsd asks to rescan). Polling sees
 * an edit within `POLL` ms whatever else the machine does. Every test that waits on a
 * watcher takes its options from here.
 */
import { readdirSync, utimesSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { lookUntil } from '../../../vitest.shared.ts';

/**
 * How often a watcher looks at the files, in ms. More than 50: Vite's chokidar drops a change
 * of a file within 50 ms of its last one, and polls 50 ms apart came 48 ms apart now and then,
 * the second of two saves never reported (Rollup's chokidar replays such a change).
 */
export const POLL = 100;

/** Vite's dev server (`server.watch`), and Vitest's through it. */
export const viteWatch = { usePolling: true, interval: POLL };

/** Rollup's `watch` (its chokidar). */
export const rollupWatch = { chokidar: { usePolling: true, interval: POLL } };

/** Rolldown's own `watch`. */
export const rolldownWatch = { watcher: { usePolling: true, pollInterval: POLL } };

/**
 * `build.watch` of Vite 8. Vite builds with Rolldown, but it sets Rolldown's `watcher` from
 * `build.watch.chokidar` (`usePolling`, `interval`) and drops a `watcher` given here: with
 * `rolldownWatch`, a watch build took the operating system's events, a first edit seen 44 s
 * late under load.
 */
export const viteBuildWatch = { chokidar: { usePolling: true, interval: POLL } };

/** webpack's and Rspack's `watchOptions` (and `compiler.watch()`'s first argument). */
export const webpackWatch = { poll: POLL, aggregateTimeout: 50 };

/**
 * For a watcher in a child process. Vite's and Vitest's: `TACTIQL_TEST_WATCH`, which the
 * fixtures' configs give as `server.watch` (Vite's chokidar reads `CHOKIDAR_USEPOLLING` only
 * after it chose FSEvents on macOS: its watcher said `usePolling: true` and took FSEvents'
 * events, seconds late under load). Watchpack's (Next's route watcher, webpack):
 * `WATCHPACK_POLLING`. Next's own compiles poll through `watchOptions.pollIntervalMs` in its
 * config.
 */
export const pollingEnv: Record<string, string> = {
  TACTIQL_TEST_WATCH: JSON.stringify(viteWatch),
  CHOKIDAR_USEPOLLING: 'true',
  CHOKIDAR_INTERVAL: String(POLL),
  WATCHPACK_POLLING: String(POLL),
};

/** Vitest's command, for a run of its own in a child process, and the environment of one that is no worker of this one. */
export const vitest = join(dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');
export function vitestEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env))
    if (!/^(VITEST|TEST|NODE_ENV$|FORCE_COLOR$)/.test(key)) env[key] = value;
  return { ...env, ...pollingEnv, NO_COLOR: '1', CI: '1' };
}

/** Touches files and directories, their contents unchanged: a save that changes nothing. */
export function touch(paths: Iterable<string>): void {
  const now = new Date();
  for (const path of paths) {
    try {
      utimesSync(path, now, now);
    } catch {
      // Gone since: nothing to touch.
    }
  }
}

/**
 * Waits until a chokidar watcher (Vite's `server.watcher`) has each path in its set. A
 * polling watcher reads a directory it is given some time after (Vite adds the project's
 * after its first `ready`), and takes a file it finds then as one that was always there: an
 * edit made before is never reported. Nor is one made before its first look at the file, which this waits for
 * too (`firstLook`). False once `timeout` ms have passed and it has looked
 * `timeout / 25` times (`lookUntil`'s rule: a stall of this process does not use up the wait).
 */
export async function watched(
  watcher: { getWatched(): Record<string, string[]> },
  paths: Iterable<string>,
  timeout = 20_000,
): Promise<boolean> {
  const wanted = [...paths];
  const missing = await lookUntil(
    () => unwatched(watcher, wanted).length,
    (count) => count === 0,
    { timeout, every: 25 },
  );
  if (missing) return false;
  await firstLook(wanted);
  return true;
}

/**
 * Waits until a polling watcher has looked once at files it just took. `fs.watchFile` reads a file
 * the first time on Node's thread pool, after it returned, and compares each later look with that
 * one: an edit made before it is what it starts from, and is never reported. The pool takes work in
 * turn, so a read asked for now starts after the watcher's. It has four threads: five reads, one
 * after the other, are not done while a thread still has to come to the watcher's.
 */
export async function firstLook(paths: readonly string[]): Promise<void> {
  for (let read = 0; read < 5; read++) await Promise.all(paths.map((path) => stat(path).catch(() => undefined)));
}

/** The paths a chokidar watcher does not have in its set (see `watched`), for a failure's message. */
export function unwatched(watcher: { getWatched(): Record<string, string[]> }, paths: Iterable<string>): string[] {
  const set = watcher.getWatched();
  return [...paths].filter((path) => !(set[dirname(path)] ?? []).includes(basename(path)));
}

/**
 * The files at a project's root and under its `src`: what a watcher has before a test edits
 * the project. Not tactiql's generated modules (`src/graphql.ts`, `src/graphql.testing.ts`),
 * which no test edits: the plugin writes them as the server starts, and a polling watcher
 * that reads `src` just before one is created and starts polling it just after never has it.
 */
export function projectFiles(root: string): string[] {
  const generated = [join(root, 'src', 'graphql.ts'), join(root, 'src', 'graphql.testing.ts')];
  const files: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true }))
    if (entry.isFile()) files.push(join(root, entry.name));
  for (const entry of readdirSync(join(root, 'src'), { withFileTypes: true, recursive: true }))
    if (entry.isFile()) files.push(join(entry.parentPath, entry.name));
  return files.filter((file) => !generated.includes(file));
}
