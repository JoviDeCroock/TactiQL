/** Tells a watcher that can only watch files that exist (Rollup's, Rolldown's) that a missing one appeared. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { statOf } from '../shared/files-on-disk.ts';

export class MissingFiles {
  /** Holds the one file, outside the project, that changes when a missing one appears. */
  private directory: string | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;

  /** The files to watch for `files`: those that exist, and in place of the missing ones a file that changes when one appears. */
  watch(files: readonly string[], log: (message: string) => void): readonly string[] {
    this.stop();
    const missing = files.filter((file) => !statOf(file));
    if (!missing.length) return files;
    if (!this.directory) {
      try {
        this.directory = mkdtempSync(join(tmpdir(), 'tactiql-watch-'));
        writeFileSync(join(this.directory, 'retry'), '');
      } catch (error) {
        log(`tactiql: could not watch for missing files: ${(error as Error).message}`);
        return files;
      }
    }
    const retry = join(this.directory, 'retry');
    this.timer = setInterval(() => {
      if (!missing.some((file) => statOf(file))) return;
      this.stop();
      try {
        writeFileSync(retry, String(Date.now()));
      } catch (error) {
        log(`tactiql: could not notify the watcher: ${(error as Error).message}`);
      }
    }, 250).unref();
    return [...files.filter((file) => !missing.includes(file)), retry];
  }

  /** Stops looking for the missing files. */
  stop(): void {
    clearInterval(this.timer);
  }

  close(log: (message: string) => void): void {
    this.stop();
    if (!this.directory) return;
    try {
      rmSync(this.directory, { recursive: true, force: true });
    } catch (error) {
      log(`tactiql: could not remove ${this.directory}: ${(error as Error).message}`);
    }
    this.directory = undefined;
  }
}
