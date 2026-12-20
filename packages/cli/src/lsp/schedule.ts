/**
 * When a project's stages run, and what each job carries. A change runs the edited module's own
 * stage after `debounce` ms without another change, and the stage that links it after `idle` ms; a
 * save runs that one and then the whole project. One job runs at a time; what waits is decided
 * when the worker is free, so a newer change replaces what had not started. Every change to the
 * text the checker reads (a buffer edited, closed, a file changed on disk) is a new generation: a
 * result of an older one is dropped, never published, and its files are checked again.
 */
import { FileChangeType } from './protocol.ts';
import type { Stage } from './stages.ts';
import type { Job, JobResult } from './wire.ts';
import type { Document } from './project.ts';

export class Schedule {
  /** Which state of the open documents a job checks. */
  generation = 0;
  /**
   * The generation, where the worker reads it while it checks (a message to it would wait until
   * its check ends): a check of an older one stops (`runJob`'s `cancelled`).
   */
  readonly current = new Int32Array(new SharedArrayBuffer(4));
  /** The job the worker has. */
  busy: Job | undefined;
  /** For tests (`holdJobs`): the job that waits for `tactiql/release`. */
  held: Job | undefined;

  private readonly options: { readonly debounce: number; readonly idle: number };
  /** Runs what is due, once the worker is free (the project's `pump`). */
  private readonly wake: () => void;
  /** The text of each buffer the worker's compiler has as an overlay. */
  private readonly sent = new Map<string, string>();
  private readonly restore = new Set<string>();
  private readonly disk = { changed: new Set<string>(), created: new Set<string>(), deleted: new Set<string>() };
  private readonly moduleQueue = new Set<string>();
  private readonly fileQueue = new Set<string>();
  private fullWanted = false;
  /**
   * A question waits for the whole check (`wholeNow`): it runs before the stage that links the
   * modules typed in, which it covers, until a whole check of the current texts is done.
   */
  private wholeFirst = false;
  private moduleDue = false;
  /** A question waits for what is not sent yet: a module stage runs for it, even with no module to check. */
  private asked = false;
  private idleDue = false;
  private debounceTimer: NodeJS.Timeout | undefined;
  private idleTimer: NodeJS.Timeout | undefined;

  constructor(options: { readonly debounce: number; readonly idle: number }, wake: () => void) {
    this.options = options;
    this.wake = wake;
  }

  /** A file to both stages that check one: its own, and the one that links it. */
  queue(path: string): void {
    this.moduleQueue.add(path);
    this.fileQueue.add(path);
  }

  queueFile(path: string): void {
    this.fileQueue.add(path);
  }

  wantFull(): void {
    this.fullWanted = true;
  }

  /**
   * A question waits for the whole check (find references): it runs as soon as the worker is free,
   * after the module stage of what was typed and in place of the stage that links it.
   */
  wholeNow(): void {
    this.fullWanted = true;
    this.wholeFirst = true;
    this.moduleDue = true;
    this.idleDue = true;
  }

  /** The text the checker reads changed: what runs or waits checks an older one. */
  changed(): void {
    this.generation++;
    Atomics.store(this.current, 0, this.generation);
  }

  /** Whether the worker's compiler has a buffer of the file as an overlay. */
  sends(path: string): boolean {
    return this.sent.has(path);
  }

  /** The overlay of the file the worker's compiler has. */
  sentText(path: string): string | undefined {
    return this.sent.get(path);
  }

  /** The checker reads the file again, not a buffer of it (with the next job). */
  restoreFile(path: string): void {
    this.restore.add(path);
  }

  /** A file changed on disk, as the next job tells the compiler. */
  diskChanged(path: string, type: number): void {
    for (const set of Object.values(this.disk)) set.delete(path);
    (type === FileChangeType.Created ? this.disk.created : type === FileChangeType.Deleted ? this.disk.deleted : this.disk.changed).add(path);
  }

  /** A new worker: its compiler has no overlay, and no job. */
  reset(): void {
    this.sent.clear();
    this.busy = undefined;
    this.held = undefined;
  }

  /** Whether a job runs that is not held. */
  cutting(): boolean {
    return this.busy !== undefined && this.busy !== this.held;
  }

  /** Not typing (a document opened, saved or closed): every stage that waits may run. */
  now(): void {
    this.moduleDue = true;
    this.idleDue = true;
    this.wake();
  }

  /** A question (a hover, references) waits for the texts the editor has: the module stage, which sends them, may run now (the project pumps). */
  hurry(): void {
    this.moduleDue = true;
    this.asked = true;
  }

  /** Whether a change the worker's compiler does not have waits for a job: a file to read again, one changed on disk. */
  unsent(): boolean {
    return this.restore.size > 0 || Object.values(this.disk).some((files) => files.size > 0);
  }

  typing(): void {
    this.moduleDue = false;
    this.idleDue = false;
    clearTimeout(this.debounceTimer);
    clearTimeout(this.idleTimer);
    this.debounceTimer = setTimeout(() => {
      this.moduleDue = true;
      this.wake();
    }, this.options.debounce);
    this.idleTimer = setTimeout(() => {
      this.idleDue = true;
      this.wake();
    }, this.options.idle);
  }

  stopTimers(): void {
    clearTimeout(this.debounceTimer);
    clearTimeout(this.idleTimer);
  }

  /**
   * The job that is due, now the worker is free (it is `busy` from now on), with the changes
   * since the last one: the overlays of `documents` that are not sent yet, the files read again.
   * `fileScope`: what a `file` stage checks besides the files queued and the open documents;
   * `generated`: a file the checker has from memory, whatever the document says. `moduleOnly`: only
   * the module stage of what was typed (a question waits, which goes before the other stages).
   */
  next(documents: ReadonlyMap<string, Document>, fileScope: () => Iterable<string>, generated: (path: string) => boolean, moduleOnly = false): Job | undefined {
    let stage: Stage;
    let files: string[] = [];
    const waiting = () => this.unsent() || [...documents.values()].some((document) => document.overlaid && this.sent.get(document.path) !== document.text);
    if (this.moduleDue && (this.moduleQueue.size || (this.asked && waiting()))) {
      stage = 'module';
      files = [...this.moduleQueue];
      this.moduleQueue.clear();
    } else if (moduleOnly) {
      return undefined;
    } else if (this.idleDue && this.fileQueue.size && !(this.wholeFirst && this.fullWanted)) {
      stage = 'file';
      files = [...new Set([...this.fileQueue, ...documents.keys(), ...fileScope()])];
      this.fileQueue.clear();
    } else if (this.idleDue && this.fullWanted) {
      stage = 'full';
      // What a file stage checks now: what the whole check finds that it would find again is its to clear.
      files = [...documents.keys()];
      this.fullWanted = false;
    } else {
      return undefined;
    }
    this.asked = false;
    const job: Job = {
      type: 'job', stage, files, generation: this.generation, overlay: {}, asOnDisk: {},
      restored: [...this.restore], changed: [...this.disk.changed], created: [...this.disk.created], deleted: [...this.disk.deleted],
    };
    this.restore.clear();
    for (const set of Object.values(this.disk)) set.clear();
    for (const path of job.restored) this.sent.delete(path);
    for (const document of documents.values()) {
      if (!document.overlaid) {
        if (!generated(document.path)) job.asOnDisk[document.path] = document.text;
        continue;
      }
      if (this.sent.get(document.path) === document.text) continue;
      job.overlay[document.path] = document.text;
      this.sent.set(document.path, document.text);
    }
    // Saved, then typed in before this job: the buffer replaces the overlay, and the file is not read again (the compiler would drop the overlay for it).
    job.restored = job.restored.filter((path) => job.overlay[path] === undefined);
    this.busy = job;
    return job;
  }

  /**
   * A job that failed and left the worker's compiler on the texts before it (see the worker): its
   * changes go with the next job again (those a later change has not replaced), and its files wait
   * to be checked again.
   */
  again(job: Job): void {
    for (const [path, text] of Object.entries(job.overlay)) if (this.sent.get(path) === text) this.sent.delete(path);
    for (const path of job.restored) if (!this.sent.has(path)) this.restore.add(path);
    const told = (path: string) => Object.values(this.disk).some((files) => files.has(path));
    for (const path of job.changed) if (!told(path)) this.disk.changed.add(path);
    for (const path of job.created) if (!told(path)) this.disk.created.add(path);
    for (const path of job.deleted) if (!told(path)) this.disk.deleted.add(path);
    if (job.stage === 'full') this.fullWanted = true;
    else for (const path of job.files) (job.stage === 'module' ? this.moduleQueue : this.fileQueue).add(path);
  }

  /** The worker is free again. False for a result of an older text: its files wait to be checked again. */
  finished(result: JobResult): boolean {
    this.busy = undefined;
    if (result.generation === this.generation) {
      // The whole check of the current texts: it checked what waits for the stage that links it.
      if (result.stage === 'full') {
        this.wholeFirst = false;
        this.fileQueue.clear();
      }
      return true;
    }
    if (result.stage === 'full') this.fullWanted = true;
    else for (const path of [...result.covered, ...result.outside]) (result.stage === 'module' ? this.moduleQueue : this.fileQueue).add(path);
    return false;
  }
}
