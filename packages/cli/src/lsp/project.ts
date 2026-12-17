/**
 * One project of the server (one TactiQL config): its open documents, the worker thread that
 * checks them, when each stage runs, and what is published for each file.
 *
 * A change runs the edited module's own stage after `debounce` ms without another change, and
 * the stage that links it after `idle` ms; a save runs that one and then the whole project. One
 * job runs at a time; what waits is decided when the worker is free, so a newer change replaces
 * what had not started. Every change to the text the checker reads (a buffer edited, closed, a
 * file changed on disk) is a new generation: a result of an older one is dropped, never published.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { Worker } from 'node:worker_threads';
import { runnable, runner } from '../runner.ts';
import { FileChangeType, type CodeAction, type LspDiagnostic, type Range } from './protocol.ts';
import { codeActionsOf, lspDiagnostic, moveEntries, type Entry, type Published } from './published.ts';
import { editBetween, type Edit } from './text.ts';
import { added, keyOf, merged, UNPARSABLE, type Stage } from './stages.ts';
import type { FromWorker, Job, JobResult, WireDiagnostic } from './wire.ts';

export interface Document {
  uri: string;
  path: string;
  version: number;
  text: string;
  /**
   * Whether the checker reads the buffer, not the file: it was edited, or opened or saved unlike
   * the file, or the file changed under it.
   */
  overlaid: boolean;
}

export interface ProjectHost {
  readonly debounce: number;
  readonly idle: number;
  readonly closeDelay: number;
  readonly holdJobs: boolean;
  readonly documentChanges: boolean;
  publish(uri: string, version: number | undefined, diagnostics: LspDiagnostic[]): void;
  notify(method: string, params: unknown): void;
  log(message: string): void;
  /** Shown to the user, and in the log. */
  warn(message: string): void;
  error(message: string): void;
  uriOf(path: string): string;
  /** The files that make a project what it is, once it starts: the editor is asked to watch those it may not. */
  watch(files: readonly string[]): void;
  /** An open document of a path, of any project or none (an operations snapshot). */
  openDocument(path: string): { version: number; text: string } | undefined;
  closed(project: Project): void;
}

let nextEntry = 1;

export class Project {
  readonly configFile: string;
  readonly root: string;
  state: 'starting' | 'ready' | 'failed' | 'closed' = 'starting';
  backend: string | undefined;
  checkerPid: number | undefined;
  /** Live watchdogs in the worker when it closed (0: none left running). */
  watchdogsAtClose: number | undefined;
  /** Timers that kept its worker alive when it closed (0: none; one would hold the shutdown's reply). */
  timersAtClose: number | undefined;
  /** Checks cut short: a restart or shutdown that found one running ended its checker. */
  interrupted = 0;
  /** The document each path is checked as: of two URIs of one file, the one opened or changed last. */
  readonly documents = new Map<string, Document>();
  /** Every open document of each path, by URI. */
  private readonly opened = new Map<string, Map<string, Document>>();
  /** Documents not checked whose text differs from the one that is: cleared once, then sent nothing. */
  private readonly silenced = new WeakSet<Document>();

  private readonly host: ProjectHost;
  /** Text with the commands it names as this project runs them (`npx --no -- tactiql codegen`), as the CLI prints them. */
  private readonly say: (text: string) => string;
  private worker: Worker | undefined;
  private generation = 0;
  /** The text of each buffer the worker's compiler has as an overlay. */
  private readonly sent = new Map<string, string>();
  private readonly restore = new Set<string>();
  private readonly disk = { changed: new Set<string>(), created: new Set<string>(), deleted: new Set<string>() };
  private readonly moduleQueue = new Set<string>();
  private readonly fileQueue = new Set<string>();
  private fullWanted = false;
  private moduleDue = false;
  private idleDue = false;
  private debounceTimer: NodeJS.Timeout | undefined;
  private idleTimer: NodeJS.Timeout | undefined;
  private closeTimer: NodeJS.Timeout | undefined;
  private busy: Job | undefined;
  private held: Job | undefined;
  private readonly published = new Map<string, Published>();
  /** Until the project starts, its config file: one that did not load is tried again when it changes. */
  private watched: Set<string>;
  private generated = new Set<string>();
  private closing: Promise<void> | undefined;
  private restarting: Promise<void> | undefined;
  private release: (() => void) | undefined;

  constructor(configFile: string, root: string, host: ProjectHost) {
    this.configFile = configFile;
    this.root = root;
    this.host = host;
    const form = runner(root);
    this.say = (text) => runnable(text, form);
    this.watched = new Set([configFile]);
    this.start();
  }

  /** A worker that ended on its own (not closed) starts again at the next document event. */
  private revive(): void {
    if (this.state === 'failed' && !this.worker) void this.restart();
  }

  private start(): void {
    this.state = 'starting';
    this.checkerPid = undefined;
    const url = new URL(import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js', import.meta.url);
    // The worker's console would be the server's stdout, which carries the protocol.
    const worker = new Worker(url, { workerData: { root: this.root, configFile: this.configFile }, stdout: true, stderr: true });
    worker.stdout.pipe(process.stderr);
    worker.stderr.pipe(process.stderr);
    worker.on('message', (message: FromWorker) => this.received(worker, message));
    worker.on('error', (error) => this.host.log(this.say(`tactiql: the checker of ${this.configFile} stopped: ${error.message}`)));
    worker.on('exit', () => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      // Ended on its own (or terminated): its checker is not closed by it.
      if (!this.release) endChecker(this.checkerPid);
      this.release?.();
      if (this.state !== 'closed') {
        this.state = 'failed';
        this.busy = undefined;
      }
    });
    this.worker = worker;
  }

  private received(worker: Worker, message: FromWorker): void {
    if (worker !== this.worker) return;
    if (message.type === 'closed') {
      this.watchdogsAtClose = message.watchdogs;
      this.timersAtClose = message.timers;
      return;
    }
    // Stopping (shut down, or for a restart): what it still finishes, or fails, is of no use.
    if (this.state === 'closed' || this.closing) return;
    switch (message.type) {
      case 'ready':
        this.state = 'ready';
        this.backend = message.backend;
        this.checkerPid = message.checkerPid;
        this.watched = new Set(message.watched);
        this.generated = new Set(message.generated);
        this.host.watch(message.watched);
        this.host.log(`tactiql: checking ${this.configFile} on ${message.backend}`);
        // Once per start: a file that becomes what codegen writes later (the watcher says) changes nothing here.
        if (message.stale.length) {
          const files = message.stale.map((file) => relative(this.root, file)).join(', ');
          this.host.warn(this.say(`tactiql: ${files} ${message.stale.length > 1 ? 'are' : 'is'} not what codegen writes for the schema now, so the editor's TypeScript ` +
            `reads other types there than tactiql checks with. Run \`tactiql codegen\` to write ${message.stale.length > 1 ? 'them' : 'it'}.`));
        }
        for (const path of this.documents.keys()) this.queue(path);
        this.now();
        return;
      case 'failed':
        this.state = 'failed';
        this.host.error(this.say(`tactiql: the project of ${this.configFile} did not start: ${message.message}`));
        return;
      case 'result':
        this.finished(message);
        return;
      case 'error':
        this.busy = undefined;
        this.host.log(this.say(`tactiql: the ${message.stage} check of ${this.configFile} failed: ${message.message}`));
        // The checker's process ended: a new one, and the open documents checked again.
        if (message.ended) void this.restart();
        else this.pump();
        return;
    }
  }

  /** A document opened, or opened again: it replaces the one of its URI. */
  open(document: Document): void {
    this.revive();
    clearTimeout(this.closeTimer);
    this.closeTimer = undefined;
    const { path } = document;
    let all = this.opened.get(path);
    if (!all) this.opened.set(path, (all = new Map()));
    all.delete(document.uri);
    all.set(document.uri, document);
    // What was published is in the text of the document checked so far, else (closed) in the file's.
    const before = this.documents.get(path);
    this.activate(document, before ? before.text : readText(path) ?? '');
    if (!this.generated.has(path)) this.overlayUnlessOnDisk(document);
    this.queue(path);
    this.now();
  }

  /** The document changed by `edits` (each in the text before it, in order): what is published of it moves with them. */
  change(document: Document, edits: readonly Edit[]): void {
    this.revive();
    const before = this.documents.get(document.path);
    if (before === document) {
      const published = this.published.get(document.path);
      if (published) published.entries = moveEntries(published.entries, document.path, edits, document.text);
    } else {
      // Another URI of the file was the one checked: this one is now.
      this.activate(document, before?.text ?? readText(document.path) ?? '');
    }
    if (this.generated.has(document.path)) return;
    document.overlaid = true;
    this.generation++;
    this.queue(document.path);
    this.typing();
  }

  save(document: Document): void {
    this.revive();
    // Saved: the file is the buffer, so the checker reads the file again (the same text, nothing to check again for it).
    if (this.documents.get(document.path) === document && document.overlaid && readText(document.path) === document.text) {
      document.overlaid = false;
      if (this.sent.has(document.path)) this.restore.add(document.path);
    }
    this.fileQueue.add(document.path);
    this.fullWanted = true;
    this.now();
  }

  close(document: Document): void {
    const { path } = document;
    const all = this.opened.get(path);
    // Replaced by a document opened again under its URI.
    if (all?.get(document.uri) !== document) return;
    all.delete(document.uri);
    if (all.size) {
      // Another URI of the file stays open: it is the one checked now.
      this.host.publish(document.uri, undefined, []);
      if (this.documents.get(path) !== document) return;
      const next = [...all.values()].at(-1)!;
      this.activate(next, document.text);
      if (!this.generated.has(path)) this.overlayUnlessOnDisk(next);
      this.queue(path);
      this.now();
      return;
    }
    this.opened.delete(path);
    this.documents.delete(path);
    if (document.overlaid) {
      // The checker reads the file again: it, and the open modules that may import it, are checked again.
      this.restore.add(path);
      this.generation++;
      this.queue(path);
      for (const open of this.documents.keys()) this.queue(open);
      this.now();
    }
    if (!this.documents.size) {
      clearTimeout(this.closeTimer);
      this.closeTimer = setTimeout(() => void this.shutdown(), this.host.closeDelay);
    }
  }

  /** Makes a document the one its path is checked as; what is published of the path moves from `base`, the text it is in. */
  private activate(document: Document, base: string): void {
    this.documents.set(document.path, document);
    this.silenced.delete(document);
    const published = this.published.get(document.path);
    const edit = published && editBetween(base, document.text);
    if (published && edit) published.entries = moveEntries(published.entries, document.path, [edit], document.text);
  }

  /** The checker reads a document opened (or checked again) as the file when they are the same, else as its buffer. */
  private overlayUnlessOnDisk(document: Document): void {
    const { path } = document;
    if (readText(path) === document.text) {
      document.overlaid = false;
      if (!this.sent.has(path)) return;
      this.restore.add(path);
    } else {
      document.overlaid = true;
      if (this.sent.get(path) === document.text) return;
    }
    this.generation++;
  }

  /** A file changed on disk (`workspace/didChangeWatchedFiles`). */
  fileChanged(path: string, type: number): void {
    if (this.watched.has(path)) {
      void this.restart();
      return;
    }
    // Not a module (a package.json, a fixture's JSON): nothing the checker reads.
    if (this.generated.has(path) || !/\.[cm]?[jt]sx?$/.test(path)) return;
    const document = this.documents.get(path);
    // The buffer is what the editor shows: a change of the file does not replace it.
    if (document?.overlaid) return;
    if (document && (type === FileChangeType.Deleted || readText(path) !== document.text)) {
      // The checker read the file, which was the buffer: it reads the buffer now.
      document.overlaid = true;
    } else {
      for (const set of Object.values(this.disk)) set.delete(path);
      (type === FileChangeType.Created ? this.disk.created : type === FileChangeType.Deleted ? this.disk.deleted : this.disk.changed).add(path);
    }
    this.generation++;
    for (const open of this.documents.keys()) this.queue(open);
    if (this.published.has(path)) this.queue(path);
    this.typing();
  }

  private queue(path: string): void {
    this.moduleQueue.add(path);
    this.fileQueue.add(path);
  }

  /** Not typing (a document opened, saved or closed): every stage that waits may run. */
  private now(): void {
    this.moduleDue = true;
    this.idleDue = true;
    this.pump();
  }

  private typing(): void {
    this.moduleDue = false;
    this.idleDue = false;
    clearTimeout(this.debounceTimer);
    clearTimeout(this.idleTimer);
    this.debounceTimer = setTimeout(() => {
      this.moduleDue = true;
      this.pump();
    }, this.host.debounce);
    this.idleTimer = setTimeout(() => {
      this.idleDue = true;
      this.pump();
    }, this.host.idle);
  }

  private pump(): void {
    if (this.state !== 'ready' || this.busy || !this.worker) return;
    let stage: Stage;
    let files: string[] = [];
    if (this.moduleDue && this.moduleQueue.size) {
      stage = 'module';
      files = [...this.moduleQueue];
      this.moduleQueue.clear();
    } else if (this.idleDue && this.fileQueue.size) {
      stage = 'file';
      files = [...this.fileSet()];
      this.fileQueue.clear();
    } else if (this.idleDue && this.fullWanted) {
      stage = 'full';
      this.fullWanted = false;
    } else {
      return;
    }
    const job: Job = {
      type: 'job', stage, files, generation: this.generation, overlay: {},
      restored: [...this.restore], changed: [...this.disk.changed], created: [...this.disk.created], deleted: [...this.disk.deleted],
    };
    this.restore.clear();
    for (const set of Object.values(this.disk)) set.clear();
    for (const path of job.restored) this.sent.delete(path);
    for (const document of this.documents.values()) {
      if (!document.overlaid || this.sent.get(document.path) === document.text) continue;
      job.overlay[document.path] = document.text;
      this.sent.set(document.path, document.text);
    }
    this.busy = job;
    if (this.host.holdJobs) {
      this.held = job;
      this.host.notify('tactiql/held', { project: this.configFile, stage, generation: job.generation });
      return;
    }
    this.worker.postMessage(job);
  }

  /**
   * What a `file` stage checks: the files changed, every open document, and every file with a
   * diagnostic of kind `file` with the modules of the stage that found it (see `Entry.scope`).
   */
  private fileSet(): Set<string> {
    const set = new Set([...this.fileQueue, ...this.documents.keys()]);
    for (const [path, state] of this.published) {
      for (const entry of state.entries) {
        if (entry.kind !== 'file') continue;
        set.add(path);
        for (const file of entry.scope) set.add(file);
      }
    }
    return set;
  }

  /** For tests (`holdJobs`): starts the job that waits. */
  releaseHeld(): boolean {
    const job = this.held;
    if (!job || !this.worker) return false;
    this.held = undefined;
    this.worker.postMessage(job);
    return true;
  }

  private finished(result: JobResult): void {
    this.busy = undefined;
    if (result.generation !== this.generation) {
      // Checked an older text: dropped, and checked again on the newer one.
      if (result.stage === 'full') this.fullWanted = true;
      else for (const path of [...result.covered, ...result.outside]) (result.stage === 'module' ? this.moduleQueue : this.fileQueue).add(path);
      this.host.notify('tactiql/checked', { project: this.configFile, stage: result.stage, generation: result.generation, dropped: true, uris: [], ms: Math.round(result.ms) });
    } else {
      this.publishResult(result);
    }
    this.pump();
  }

  private publishResult(result: JobResult): void {
    const byFile = new Map<string, WireDiagnostic[]>();
    for (const wire of result.diagnostics) {
      const list = byFile.get(wire.diagnostic.file);
      if (list) list.push(wire);
      else byFile.set(wire.diagnostic.file, [wire]);
    }
    const covered = new Set(result.covered);
    if (result.stage === 'full') for (const path of [...byFile.keys(), ...this.published.keys()]) covered.add(path);
    // A file stage's own modules: what it finds in a file it did not check is added there, nothing cleared.
    const scope = result.stage === 'file' ? result.covered : [];
    const key = (entry: Entry) => keyOf(entry.wire.diagnostic);
    const uris: string[] = [];
    // No module of the project (a buffer that ended before it was saved): nothing of it is known.
    for (const path of result.outside) {
      if (covered.has(path) || !this.published.delete(path)) continue;
      this.host.publish(this.uriOf(path), this.documents.get(path)?.version, []);
      uris.push(this.uriOf(path));
    }
    for (const path of covered) {
      const document = this.documents.get(path);
      const found = byFile.get(path) ?? [];
      // While an open module does not parse, what it had stays: the editor's TypeScript says where it does not.
      if (document && found.some((wire) => wire.diagnostic.code === UNPARSABLE)) continue;
      const previous = this.current(path);
      const entries = merged(previous, found.map((wire) => this.entry(wire, result.stage === 'full' ? [path] : scope)), result.stage, key);
      if (!entries.length && !this.published.has(path) && !document) continue;
      this.published.set(path, { entries });
      uris.push(...this.publishFile(path, entries));
    }
    if (result.stage === 'file') {
      for (const [path, found] of byFile) {
        if (covered.has(path) || result.outside.includes(path)) continue;
        const previous = this.current(path);
        const entries = added(previous, found.map((wire) => this.entry(wire, scope)), key);
        if (entries.length === previous.length) continue;
        this.published.set(path, { entries });
        uris.push(...this.publishFile(path, entries));
      }
    }
    this.host.notify('tactiql/checked', { project: this.configFile, stage: result.stage, generation: result.generation, dropped: false, uris, ms: Math.round(result.ms) });
  }

  /** What is published of a file, in the text of its open document. */
  private current(path: string): Entry[] {
    return this.published.get(path)?.entries ?? [];
  }

  private readonly uriOf = (path: string): string => this.documents.get(path)?.uri ?? this.host.uriOf(path);

  /** Whether a change of the file starts it again (its config, schema, a tsconfig), wherever it is. */
  watches(path: string): boolean {
    return this.watched.has(path);
  }

  /** Whether it published diagnostics for a file. */
  publishes(path: string): boolean {
    return this.published.has(path);
  }

  /**
   * The fixes of the diagnostics at a range of an open document, as code actions: of a module,
   * the one its file is checked as; else a file it publishes for (an operations snapshot).
   */
  codeActions(document: Document, range: Range, ids: ReadonlySet<number>): CodeAction[] {
    if (this.documents.has(document.path) && this.documents.get(document.path) !== document) return [];
    const open = (file: string) => this.documents.get(file) ?? this.host.openDocument(file);
    const versionOf = (file: string) => open(file)?.version ?? null;
    const textOf = (file: string) => {
      const found = open(file);
      return found ? found.text : readText(file);
    };
    return codeActionsOf(this.current(document.path), range, ids, versionOf, textOf, this.uriOf, this.say, this.host.documentChanges);
  }

  /**
   * Publishes a file's entries, under the open document's version if it is open; to another URI
   * of the file the same, while its text is the same, else nothing once cleared. Returns the URIs.
   */
  private publishFile(path: string, entries: readonly Entry[]): string[] {
    const document = this.documents.get(path);
    const diagnostics = entries.map((entry) => lspDiagnostic(entry, this.uriOf, this.say));
    const uris = [document?.uri ?? this.host.uriOf(path)];
    this.host.publish(uris[0]!, document?.version, diagnostics);
    for (const other of this.opened.get(path)?.values() ?? []) {
      if (other === document) continue;
      if (other.text === document?.text) {
        this.silenced.delete(other);
        this.host.publish(other.uri, other.version, diagnostics);
      } else if (!this.silenced.has(other)) {
        this.silenced.add(other);
        this.host.publish(other.uri, other.version, []);
      } else {
        continue;
      }
      uris.push(other.uri);
    }
    return uris;
  }

  private entry(wire: WireDiagnostic, scope: readonly string[]): Entry {
    return { id: nextEntry++, kind: wire.kind, wire, scope: wire.kind === 'file' ? scope : [] };
  }

  /**
   * The config, schema or tsconfig changed: a new compiler, the open documents checked again.
   * One at a time: a restart asked while one stops the old worker joins it, since the worker it
   * starts reads the files as they are then. One asked once the new worker has started (it may
   * have read them already) stops that one in turn.
   */
  private restart(): Promise<void> {
    if (this.state === 'closed') return Promise.resolve();
    // What the old compiler still finishes is of another config: dropped.
    this.generation++;
    this.restarting ??= (async () => {
      try {
        await this.stopWorker();
      } finally {
        this.restarting = undefined;
      }
      // Shut down while the old one stopped.
      if ((this.state as Project['state']) === 'closed') return;
      for (const path of this.documents.keys()) this.queue(path);
      this.sent.clear();
      this.busy = undefined;
      this.held = undefined;
      this.start();
    })();
    return this.restarting;
  }

  /**
   * Closes the worker and its checker. A check that runs is not waited for (what it finds is
   * dropped): its checker is ended at once, by the pid the worker reported, which fails the check;
   * the worker then closes as it does when idle. A worker that does not close in time is
   * terminated, its checker ended the same way.
   */
  private stopWorker(): Promise<void> {
    const worker = this.worker;
    if (!worker) return Promise.resolve();
    this.closing ??= new Promise<void>((resolve) => {
      const pid = this.checkerPid;
      const timer = setTimeout(() => {
        endChecker(pid);
        void worker.terminate();
      }, 10_000);
      this.release = () => {
        clearTimeout(timer);
        this.release = undefined;
        this.closing = undefined;
        resolve();
      };
      worker.postMessage({ type: 'close' });
      if (this.busy && this.busy !== this.held) {
        this.interrupted++;
        endChecker(pid);
      }
    });
    return this.closing;
  }

  /**
   * Stops the checker; what was published is cleared first, so that it does not clear what a new
   * project of the same config (a document opened while this one stops) publishes meanwhile.
   */
  async shutdown(): Promise<void> {
    if (this.state === 'closed') return;
    this.state = 'closed';
    clearTimeout(this.debounceTimer);
    clearTimeout(this.idleTimer);
    clearTimeout(this.closeTimer);
    for (const path of this.published.keys()) {
      this.host.publish(this.uriOf(path), undefined, []);
      for (const other of this.opened.get(path)?.values() ?? []) if (other !== this.documents.get(path)) this.host.publish(other.uri, undefined, []);
    }
    this.published.clear();
    await this.stopWorker();
    this.host.closed(this);
  }

  status() {
    return {
      configFile: this.configFile,
      state: this.state,
      backend: this.backend,
      checkerPid: this.checkerPid,
      generation: this.generation,
      documents: [...this.documents.keys()],
      watchdogsAtClose: this.watchdogsAtClose,
      timersAtClose: this.timersAtClose,
      interrupted: this.interrupted,
    };
  }
}

/**
 * Ends a checker process this server started (a worker of it did), by the pid the worker
 * reported: only while that pid is still a child of this process, never by name.
 */
function endChecker(pid: number | undefined): void {
  if (!pid) return;
  const parent = spawnSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' }).stdout?.trim();
  if (Number(parent) !== process.pid) return;
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // Ended already.
  }
}

function readText(path: string): string | undefined {
  try {
    return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  } catch {
    return undefined;
  }
}
