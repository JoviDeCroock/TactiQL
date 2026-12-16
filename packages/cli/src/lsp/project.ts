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
import { Worker } from 'node:worker_threads';
import { DiagnosticSeverity, FileChangeType, type CodeAction, type LspDiagnostic, type Range, type TextDocumentEdit, type WorkspaceEdit } from './protocol.ts';
import { merged, UNPARSABLE, type Kind, type Stage } from './stages.ts';
import { LineIndex, offsetMapper } from './text.ts';
import type { FromWorker, Job, JobResult, WireDiagnostic } from './wire.ts';

export interface Document {
  uri: string;
  path: string;
  version: number;
  text: string;
  /** Whether the checker reads the buffer, not the file: since it was edited, or opened unlike the file. */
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
  error(message: string): void;
  uriOf(path: string): string;
  closed(project: Project): void;
}

interface Entry {
  id: number;
  kind: Kind;
  wire: WireDiagnostic;
  /** Moved to a newer text than the one it was found in: its fix is not offered. */
  moved: boolean;
  /** The version of each open document its fix edits, when it was found. */
  versions: Map<string, number | null>;
}

interface Published {
  /** The text of an open document the entries' offsets are in (undefined: the file on disk). */
  base: string | undefined;
  entries: Entry[];
}

const SEVERITY = { error: DiagnosticSeverity.Error, warning: DiagnosticSeverity.Warning, note: DiagnosticSeverity.Information } as const;

let nextEntry = 1;

export class Project {
  readonly configFile: string;
  readonly root: string;
  state: 'starting' | 'ready' | 'failed' | 'closed' = 'starting';
  backend: string | undefined;
  checkerPid: number | undefined;
  /** Live watchdogs in the worker when it closed (0: none left running). */
  watchdogsAtClose: number | undefined;
  /** Checks cut short: a restart or shutdown that found one running ended its checker. */
  interrupted = 0;
  readonly documents = new Map<string, Document>();

  private readonly host: ProjectHost;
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
    worker.on('error', (error) => this.host.log(`tactiql: the checker of ${this.configFile} stopped: ${error.message}`));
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
        this.host.log(`tactiql: checking ${this.configFile} on ${message.backend}`);
        for (const path of this.documents.keys()) this.queue(path);
        this.now();
        return;
      case 'failed':
        this.state = 'failed';
        this.host.error(`tactiql: the project of ${this.configFile} did not start: ${message.message}`);
        return;
      case 'result':
        this.finished(message);
        return;
      case 'error':
        this.busy = undefined;
        this.host.log(`tactiql: the ${message.stage} check of ${this.configFile} failed: ${message.message}`);
        // The checker's process ended: a new one, and the open documents checked again.
        if (message.ended) void this.restart();
        else this.pump();
        return;
    }
  }

  open(document: Document): void {
    this.revive();
    clearTimeout(this.closeTimer);
    this.closeTimer = undefined;
    this.documents.set(document.path, document);
    const disk = readText(document.path);
    // What was published while it was closed is in the file on disk.
    const published = this.published.get(document.path);
    if (published && published.base === undefined) published.base = disk ?? document.text;
    if (disk !== document.text && !this.generated.has(document.path)) {
      document.overlaid = true;
      this.generation++;
    }
    this.queue(document.path);
    this.now();
  }

  change(document: Document): void {
    this.revive();
    if (this.generated.has(document.path)) return;
    document.overlaid = true;
    this.generation++;
    this.queue(document.path);
    this.typing();
  }

  save(document: Document): void {
    this.revive();
    this.fileQueue.add(document.path);
    this.fullWanted = true;
    this.now();
  }

  close(document: Document): void {
    this.documents.delete(document.path);
    if (document.overlaid) {
      // The checker reads the file again: it, and the open modules that may import it, are checked again.
      this.restore.add(document.path);
      this.generation++;
      this.queue(document.path);
      for (const open of this.documents.keys()) this.queue(open);
      this.now();
    }
    if (!this.documents.size) {
      clearTimeout(this.closeTimer);
      this.closeTimer = setTimeout(() => void this.shutdown(), this.host.closeDelay);
    }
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
    if (document && type === FileChangeType.Deleted) {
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
      files = [...this.fileQueue];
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
    const uris: string[] = [];
    // No module of the project (a buffer that ended before it was saved): nothing of it is known.
    for (const path of result.outside) {
      if (covered.has(path) || !this.published.delete(path)) continue;
      this.host.publish(this.host.uriOf(path), this.documents.get(path)?.version, []);
      uris.push(this.host.uriOf(path));
    }
    for (const path of covered) {
      const document = this.documents.get(path);
      const found = byFile.get(path) ?? [];
      // While an open module does not parse, what it had stays: the editor's TypeScript says where it does not.
      if (document && found.some((wire) => wire.diagnostic.code === UNPARSABLE)) continue;
      const previous = this.current(path);
      const entries = merged(previous, found.map((wire) => this.entry(wire)), result.stage);
      if (!entries.length && !this.published.has(path) && !document) continue;
      this.published.set(path, { base: document?.text, entries });
      const uri = document?.uri ?? this.host.uriOf(path);
      this.host.publish(uri, document?.version, entries.map((entry) => this.lsp(entry)));
      uris.push(uri);
    }
    this.host.notify('tactiql/checked', { project: this.configFile, stage: result.stage, generation: result.generation, dropped: false, uris, ms: Math.round(result.ms) });
  }

  private entry(wire: WireDiagnostic): Entry {
    const versions = new Map<string, number | null>();
    for (const edit of wire.edits) versions.set(edit.file, this.documents.get(edit.file)?.version ?? null);
    return { id: nextEntry++, kind: wire.kind, wire, moved: false, versions };
  }

  /** What is published of a file, its offsets moved to the open document's text when it changed since. */
  private current(path: string): Entry[] {
    const state = this.published.get(path);
    if (!state) return [];
    const document = this.documents.get(path);
    if (!document || state.base === undefined || state.base === document.text) return state.entries;
    const move = offsetMapper(state.base, document.text);
    const index = new LineIndex(document.text);
    state.entries = state.entries.map((entry): Entry => {
      const diagnostic = { ...entry.wire.diagnostic, start: move(entry.wire.diagnostic.start, 'start'), end: move(entry.wire.diagnostic.end, 'end') };
      const related = entry.wire.related.map((related, at) => {
        const original = entry.wire.diagnostic.related?.[at];
        if (related.file !== path || !original) return related;
        return { ...related, range: index.range(move(original.start, 'start'), move(original.end, 'end')) };
      });
      const moved = { ...entry.wire, diagnostic, range: index.range(diagnostic.start, diagnostic.end), related };
      return { ...entry, wire: moved, moved: true };
    });
    state.base = document.text;
    return state.entries;
  }

  private lsp(entry: Entry): LspDiagnostic {
    const { diagnostic, range, related } = entry.wire;
    return {
      range,
      severity: SEVERITY[diagnostic.severity],
      code: diagnostic.code,
      source: 'tactiql',
      message: diagnostic.help ? `${diagnostic.message}\n\n${diagnostic.help}` : diagnostic.message,
      ...(related.length ? { relatedInformation: related.map((each) => ({ location: { uri: this.host.uriOf(each.file), range: each.range }, message: each.message })) } : {}),
      data: { id: entry.id },
    };
  }

  /** The fixes of the diagnostics at a range of an open document, as code actions. */
  codeActions(path: string, range: Range, ids: ReadonlySet<number>): CodeAction[] {
    const actions: CodeAction[] = [];
    const seen = new Set<string>();
    for (const entry of this.current(path)) {
      const { wire } = entry;
      if (!wire.edits.length || entry.moved || !wire.diagnostic.fix) continue;
      if (!ids.has(entry.id) && !overlaps(wire.range, range)) continue;
      // Made for the text as it was: a document it edits that changed since (or closed) gets no edit.
      if ([...entry.versions].some(([file, version]) => (this.documents.get(file)?.version ?? null) !== version)) continue;
      const key = JSON.stringify(wire.edits);
      if (seen.has(key)) continue;
      seen.add(key);
      const byFile = new Map<string, TextDocumentEdit>();
      for (const edit of wire.edits) {
        let change = byFile.get(edit.file);
        if (!change) byFile.set(edit.file, (change = { textDocument: { uri: this.host.uriOf(edit.file), version: this.documents.get(edit.file)?.version ?? null }, edits: [] }));
        change.edits.push({ range: edit.range, newText: edit.text });
      }
      const edit: WorkspaceEdit = this.host.documentChanges
        ? { documentChanges: [...byFile.values()] }
        : { changes: Object.fromEntries([...byFile.values()].map((change) => [change.textDocument.uri, change.edits])) };
      actions.push({ title: wire.diagnostic.fix.description, kind: 'quickfix', diagnostics: [this.lsp(entry)], isPreferred: true, edit });
    }
    return actions;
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
    for (const path of this.published.keys()) this.host.publish(this.documents.get(path)?.uri ?? this.host.uriOf(path), undefined, []);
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

const before = (a: { line: number; character: number }, b: { line: number; character: number }) =>
  a.line < b.line || (a.line === b.line && a.character < b.character);

/** Whether two ranges share a position (touching counts: a cursor at the end of a squiggle). */
function overlaps(a: Range, b: Range): boolean {
  return !before(a.end, b.start) && !before(b.end, a.start);
}
