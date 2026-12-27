/** What a build session knows of the files on disk: their stamps, and what each held when it was last taken into account. */
import type { Compiler } from '../compiler/compiler.ts';
import { ownFrame, within } from '../checker/text-reads.ts';
import { digestText, fileStamp, plainText, statOf } from '../shared/files-on-disk.ts';

export class KnownFiles {
  /** File stamps of the files the compiler has read, to find changes between builds. */
  private seen = new Map<string, string>();
  /** When the compiler started reading the project (`start`, a restart): a file written before is as it read it. */
  startedAt = -Infinity;
  /**
   * What each file held when the session last took it into account (the project's files as
   * the compiler read them when it started, then each file `changed` took): a reported change
   * that leaves a file so changes nothing. Not what the checker holds now, which a tool's
   * `transform` can bring up to date before the file's own change is reported.
   */
  private accounted = new Map<string, string>();

  clear(): void {
    this.seen.clear();
    this.accounted.clear();
  }

  remember(file: string): void {
    const stamp = fileStamp(file);
    if (stamp !== undefined) this.seen.set(file, stamp);
  }

  /** Remembers files whose stamp is not known: one that is known is brought up to date by `changed`. */
  rememberNew(files: Iterable<string>): void {
    for (const file of files) if (!this.seen.has(file)) this.remember(file);
  }

  forget(file: string): void {
    this.seen.delete(file);
  }

  /** The files whose stamp is not the one known, with the new one: undefined for a file that is gone. */
  *moved(): Iterable<readonly [file: string, stamp: string | undefined]> {
    for (const [file, stamp] of this.seen) {
      const now = fileStamp(file);
      if (now !== stamp) yield [file, now];
    }
  }

  /** Takes the project's files as the compiler read them, and the files it reads besides, into account (see `accounted`). */
  account(compiler: Compiler): void {
    // What it reads (every file of the project, digested to tell later which ones changed) is owed by no frame:
    // nothing the compiler keeps is made of it.
    within(ownFrame(), () => {
      this.accounted.clear();
      for (const file of compiler.projectFiles()) {
        const text = compiler.sourceTextOf(file);
        if (text !== undefined) this.accounted.set(file, digestText(text));
      }
      for (const file of this.seen.keys()) if (!this.accounted.has(file)) this.take(file);
    });
  }

  /** Takes a file as it is now into account (see `accounted`); a file gone is forgotten. */
  take(file: string): void {
    // As `account` digests it: the text the checker holds, without a byte order mark.
    const text = plainText(file);
    if (text === undefined) this.accounted.delete(file);
    else this.accounted.set(file, digestText(text));
  }

  /**
   * Whether a file a watcher reported differs from what the session took into account (see
   * `accounted`), or from what the checker holds of it (a tool's `transform` of text the file no
   * longer has). A directory always does: what is in it is the project's files, which `changed` looks at.
   */
  differs(file: string, compiler: Compiler): boolean {
    const stat = statOf(file);
    if (stat?.isDirectory()) return true;
    const text = plainText(file);
    // (The session's own question, owed by no frame: with none, what every module's record says would be of this file too.)
    const held = within(ownFrame(), () => compiler.sourceTextOf(file));
    if (held !== undefined && held !== text) return true;
    const before = this.accounted.get(file);
    if (before === undefined) return text !== undefined && !((stat?.mtimeMs ?? Infinity) < this.startedAt);
    if (text === undefined || digestText(text) !== before) return true;
    // Saving identical bytes should cost one read, even across many polls.
    // Use the stamp from before the read so an intervening edit is seen too.
    if (stat && this.seen.has(file)) this.seen.set(file, fileStamp(stat)!);
    return false;
  }
}
