/**
 * How the tests watch files: by polling, not by the operating system's events. On macOS
 * those come from fseventsd, which the whole machine shares: with other processes writing
 * many files it reported no edit for seconds (a watch test of 10 s took 95), and the
 * watchers drop some on top (Rollup's chokidar drops an FSEvents change within 50 ms of the
 * last one of the file, and the events of a stream fseventsd asks to rescan). Polling sees
 * an edit within `POLL` ms whatever else the machine does. Every test that waits on a
 * watcher takes its options from here.
 */
import { utimesSync } from 'node:fs';

/** How often a watcher looks at the files, in ms. */
export const POLL = 50;

/** Vite's dev server (`server.watch`), and Vitest's through it. */
export const viteWatch = { usePolling: true, interval: POLL };

/** Rollup's `watch` (its chokidar). */
export const rollupWatch = { chokidar: { usePolling: true, interval: POLL } };

/** Rolldown's `watch`, and `build.watch` of Vite 8, which builds with Rolldown. */
export const rolldownWatch = { watcher: { usePolling: true, pollInterval: POLL } };

/**
 * For a watcher in a child process: chokidar's (Vite, Vitest, Rollup) and watchpack's (Next's
 * route watcher and webpack). Next's own compiles poll through `watchOptions.pollIntervalMs`
 * in its config.
 */
export const pollingEnv: Record<string, string> = { CHOKIDAR_USEPOLLING: 'true', CHOKIDAR_INTERVAL: String(POLL), WATCHPACK_POLLING: String(POLL) };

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
