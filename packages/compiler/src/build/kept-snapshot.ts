/** The operations snapshot of a build session, made again only for the modules that changed since it was last made. */
import type { Compiler } from '../compiler/compiler.ts';
import { readSnapshot, renderSnapshot } from '../reports/snapshot/format.ts';
import { writeSnapshot } from '../reports/snapshot.ts';
import { SnapshotTracker } from '../reports/snapshot/tracker.ts';
import type { Steps } from '../shared/steps.ts';

export class KeptSnapshot {
  /** The snapshot as last written, kept up to date from what changes; none after a change that makes another of it. */
  private tracker: SnapshotTracker | undefined;
  /** The files changed, and the modules compiled again because of them, since the snapshot was last made. */
  private changes = new Set<string>();
  /** The modules those changes reached through imports, before and after (see `Compiler.changes`). */
  private reached = new Set<string>();

  /** Another project or none: nothing is kept (a closed session's tracker would keep its compiler). */
  clear(): void {
    this.tracker = undefined;
    this.changes.clear();
    this.reached.clear();
  }

  /** What a change reached. `whole`: another schema or tsconfig, or a file that comes or goes, is another snapshot. */
  changed(files: Iterable<string>, reached: Iterable<string>, whole: boolean): void {
    if (whole) this.tracker = undefined;
    for (const file of files) this.changes.add(file);
    for (const file of reached) this.reached.add(file);
  }

  /** Writes the snapshot to `file`, in steps, unless it holds it or a module has errors. Returns whether it wrote. */
  *writeSteps(compiler: Compiler, file: string): Steps<boolean> {
    let snapshot;
    if (this.tracker?.ready) {
      snapshot = yield* this.tracker.updateSteps(this.changes, this.reached);
    } else {
      const tracker = new SnapshotTracker(compiler);
      snapshot = yield* tracker.resetSteps(yield* compiler.checkSteps());
      this.tracker = tracker;
    }
    this.changes.clear();
    this.reached.clear();
    if (!snapshot) return false;
    return writeSnapshot({ file, text: renderSnapshot(snapshot), current: readSnapshot(file) });
  }
}
