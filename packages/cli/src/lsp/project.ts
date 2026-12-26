/**
 * One project of the server (one TactiQL config): its open documents, which of them the checker
 * reads as buffers, and what a document event or a change on disk asks of the other parts: the
 * worker and its checker (checker.ts), when each stage runs (schedule.ts), what is published for
 * each file (published.ts).
 */
import { basename, relative } from 'node:path';
import { baseSnapshot, headOf } from '../diff.ts';
import { runnable, runner } from '../runner.ts';
import { Checker } from './checker.ts';
import { FileChangeType, type CodeAction, type LspDiagnostic, type Range, type WorkspaceEdit } from './protocol.ts';
import { PublishedFiles } from './published.ts';
import { Schedule } from './schedule.ts';
import { readText, type Edit } from './text.ts';
import type { FromWorker, JobResult, QuestionKind, Questions, Ready, WireLens } from './wire.ts';

/** The files `runner` reads the project's package manager from. */
const RUNNER_FILES = new Set(['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb']);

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

/** What a question that never reached the worker answers once it is cancelled, or replaced by a newer one of its kind. */
export const CANCELLED = Symbol('cancelled');

/** An editor's question about a version of a document, waiting for the worker to have its texts (see `Project.ask`). */
interface PendingQuestion {
  /** Of one kind and document (and lens), at most one question waits: a newer one replaces it. */
  key: string;
  document: Document;
  version: number;
  /**
   * Its answer is of every module (references): it also waits for the other documents' texts and
   * the files to read again, and for the whole check of them, which makes its answer a lookup.
   */
  everyText: boolean;
  /** Asks the worker; what it answers is given only while the question is current. `done`: the worker is free again. */
  ask(done: () => void): void;
  /** Answers null. */
  drop(): void;
  /** Answers CANCELLED. */
  cancel(): void;
}

export interface ProjectHost {
  readonly debounce: number;
  readonly idle: number;
  readonly closeDelay: number;
  readonly holdJobs: boolean;
  readonly documentChanges: boolean;
  /** Whether the editor applies an edit the server sends: a fix it cannot guard by versions is a command then. */
  readonly applyEdit: boolean;
  /** Sends an edit to the editor to apply (`workspace/applyEdit`). */
  sendEdit(label: string, edit: WorkspaceEdit): void;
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
  /** Asks the editor for the lenses and inlay hints again (`workspace/codeLens/refresh`, `workspace/inlayHint/refresh`), each where it takes that. */
  refreshWhole(): void;
  closed(project: Project): void;
}

export class Project {
  readonly configFile: string;
  readonly root: string;
  /** The document each path is checked as: of two URIs of one file, the one opened or changed last. */
  readonly documents = new Map<string, Document>();
  /** Every open document of each path, by URI. */
  private readonly opened = new Map<string, Map<string, Document>>();
  /** Open documents that are no module, by URI: the project runs for one only if it is its operations snapshot. */
  private readonly aside = new Map<string, Document>();

  private readonly host: ProjectHost;
  /** Text with the commands it names as this project runs them (`npx --no -- tactiql codegen`), as the CLI prints them. */
  readonly say: (text: string) => string;
  private readonly checker: Checker;
  private readonly schedule: Schedule;
  private readonly published: PublishedFiles;
  /** Until the project starts, its config file: one that did not load is tried again when it changes. */
  private watched: Set<string>;
  private generated = new Set<string>();
  private snapshot: string | undefined;
  /** The operations snapshot at the base `tactiql diff` compares with, read once per commit checked out (see `cost`). */
  private base: { head: string; text: string } | undefined;
  /** How the project runs tactiql (`runner`): its package manager, from package.json and the lockfiles. */
  private form: string;
  private closeTimer: NodeJS.Timeout | undefined;
  private closed = false;
  private questions: PendingQuestion[] = [];
  /** The question the worker answers now: no job and no other question is given it until it has. */
  private asking: PendingQuestion | undefined;
  /** Questions given to the worker, and those it has answered, for `tactiql/status`. */
  private asked = 0;
  private answered = 0;
  /** The generation of the texts the last whole check that was published checked (none since a start). */
  private wholeGeneration: number | undefined;
  /** A job failed, and no job has finished since. */
  private retrying = false;
  /** A job failed again before any finished: no job runs until the next document event. */
  private broken = false;
  /** It was the checker's process that ended (`broken`): the next document event starts a new worker. */
  private brokenEnded = false;

  constructor(configFile: string, root: string, host: ProjectHost) {
    this.configFile = configFile;
    this.root = root;
    this.host = host;
    this.form = runner(root);
    this.say = (text) => runnable(text, this.form);
    this.watched = new Set([configFile]);
    this.published = new PublishedFiles(host, this.documents, this.opened, this.say);
    this.schedule = new Schedule(host, () => this.pump());
    this.checker = new Checker(configFile, root, this.schedule.current, {
      log: (message) => host.log(this.say(message)),
      cutting: () => this.schedule.cutting(),
      ready: (message) => this.ready(message),
      failed: (message) => {
        this.settleQuestions();
        host.error(this.say(`tactiql: the project of ${this.configFile} did not start: ${message}`));
      },
      result: (result) => this.finished(result),
      error: (message) => this.failed(message),
      exited: () => {
        this.schedule.busy = undefined;
        // Until a document event starts it again: nothing answers them.
        this.settleQuestions();
      },
    });
    this.checker.start();
  }

  get state(): 'starting' | 'ready' | 'failed' | 'closed' {
    return this.closed ? 'closed' : this.broken ? 'failed' : this.checker.state;
  }

  private ready(message: Ready): void {
    this.watched = new Set(message.watched);
    this.generated = new Set(message.generated);
    this.snapshot = message.snapshot;
    this.host.watch(message.watched);
    this.host.log(`tactiql: checking ${this.configFile} on ${message.backend}`);
    // Once per start: a file that becomes what codegen writes later (the watcher says) changes nothing here.
    if (message.stale.length) {
      const files = message.stale.map((file) => relative(this.root, file)).join(', ');
      this.host.warn(this.say(`tactiql: ${files} ${message.stale.length > 1 ? 'are' : 'is'} not what codegen writes for the schema now, so the editor's TypeScript ` +
        `reads other types there than tactiql checks with. Run \`tactiql codegen\` to write ${message.stale.length > 1 ? 'them' : 'it'}.`));
    }
    for (const path of this.documents.keys()) this.schedule.queue(path);
    // The operations snapshot is open: the whole check says whether it is stale.
    if (this.snapshotOpen()) this.schedule.wantFull();
    this.schedule.now();
    this.closeIfIdle();
  }

  /** Whether the operations snapshot is open (as a document aside). */
  private snapshotOpen(): boolean {
    return this.snapshot !== undefined && [...this.aside.values()].some((document) => document.path === this.snapshot);
  }

  /** Nothing of the project is open (no module, not its snapshot): it stops after `closeDelay`. */
  private closeIfIdle(): void {
    if (this.documents.size || this.snapshotOpen() || (this.state !== 'ready' && this.aside.size)) return;
    clearTimeout(this.closeTimer);
    this.closeTimer = setTimeout(() => void this.shutdown(), this.host.closeDelay);
  }

  /**
   * A document opened that is no module (a .graphql file): if it is the operations snapshot, the
   * whole check runs, which says whether it is stale, on its URI; else, with no module open, the
   * project stops again (known once it has started, from its config).
   */
  openAside(document: Document): void {
    this.revive();
    clearTimeout(this.closeTimer);
    this.closeTimer = undefined;
    this.aside.set(document.uri, document);
    if (this.state !== 'ready') return;
    if (document.path === this.snapshot) {
      this.schedule.wantFull();
      this.schedule.now();
    }
    this.closeIfIdle();
  }

  /** A document aside saved: the operations snapshot is checked again, as the file on disk. */
  saveAside(document: Document): void {
    if (this.aside.get(document.uri) !== document || document.path !== this.snapshot) return;
    this.revive();
    this.schedule.wantFull();
    this.schedule.now();
  }

  closeAside(document: Document): void {
    if (this.aside.get(document.uri) !== document) return;
    this.aside.delete(document.uri);
    this.closeIfIdle();
  }

  /**
   * At a document event: a worker that ended on its own (not closed) starts again, and so does one whose
   * checker ended twice (`broken`); after a job that failed twice on a worker that runs, the jobs run again.
   */
  private revive(): void {
    if (this.closed) return;
    const restart = (this.broken && this.brokenEnded) || (this.checker.state === 'failed' && !this.checker.running);
    this.broken = false;
    if (restart) void this.restart();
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
    this.schedule.queue(path);
    this.schedule.now();
  }

  /** The document changed by `edits` (each in the text before it, in order) from `text`: what is published of it moves with them. */
  change(document: Document, edits: readonly Edit[], text: string): void {
    this.revive();
    const before = this.documents.get(document.path);
    if (before === document) {
      this.published.move(document.path, edits, document.text, text);
    } else {
      // Another URI of the file was the one checked: this one is now.
      this.activate(document, before?.text ?? readText(document.path) ?? '');
    }
    if (!this.generated.has(document.path)) {
      document.overlaid = true;
      this.schedule.changed();
      this.schedule.queue(document.path);
      this.schedule.typing();
    }
    // A question asked at the version before is of other text: it is answered with nothing.
    this.pump();
  }

  save(document: Document): void {
    this.revive();
    // Saved: the file is the buffer, so the checker reads the file again (the same text, nothing to check again for it).
    if (this.documents.get(document.path) === document && document.overlaid && readText(document.path) === document.text) {
      document.overlaid = false;
      if (this.schedule.sends(document.path)) this.schedule.restoreFile(document.path);
    }
    this.schedule.queueFile(document.path);
    this.schedule.wantFull();
    this.schedule.now();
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
      this.schedule.queue(path);
      this.schedule.now();
      return;
    }
    this.opened.delete(path);
    this.documents.delete(path);
    if (document.overlaid) {
      // The checker reads the file again: it, and the open modules that may import it, are checked again.
      this.schedule.restoreFile(path);
      this.schedule.changed();
      this.schedule.queue(path);
      for (const open of this.documents.keys()) this.schedule.queue(open);
      this.schedule.now();
    }
    this.closeIfIdle();
  }

  /** Makes a document the one its path is checked as; what is published of the path moves from `base`, the text it is in. */
  private activate(document: Document, base: string): void {
    this.documents.set(document.path, document);
    this.published.activated(document, base);
  }

  /** The checker reads a document opened (or checked again) as the file when they are the same, else as its buffer. */
  private overlayUnlessOnDisk(document: Document): void {
    const { path } = document;
    if (readText(path) === document.text) {
      document.overlaid = false;
      if (!this.schedule.sends(path)) return;
      this.schedule.restoreFile(path);
    } else {
      document.overlaid = true;
      if (this.schedule.sentText(path) === document.text) return;
    }
    this.schedule.changed();
  }

  /** A file changed on disk (`workspace/didChangeWatchedFiles`). */
  fileChanged(path: string, type: number): void {
    // Before a restart: a package.json the compiler reads (its own packages) also says how the project runs tactiql.
    if (RUNNER_FILES.has(basename(path))) this.runnerChanged();
    if (this.watched.has(path)) {
      void this.restart();
      return;
    }
    // The operations snapshot: only the whole check compares it.
    if (path === this.snapshot) {
      this.schedule.wantFull();
      this.schedule.typing();
      return;
    }
    // Not a module (a package.json, a fixture's JSON): nothing the checker reads.
    if (this.generated.has(path) || !/\.[cm]?[jt]sx?$/.test(path)) return;
    const document = this.documents.get(path);
    // The buffer is what the editor shows: a change of the file does not replace it.
    if (document?.overlaid) return;
    if (document && type !== FileChangeType.Deleted && readText(path) === document.text) {
      // The file is the buffer (the editor saved it): each job makes sure the checker has that text.
      return;
    }
    if (document) {
      // The checker read the file, which was the buffer: it reads the buffer now.
      document.overlaid = true;
    } else {
      // Whether the change touches a module of the project the job says (a full check follows, see `finished`).
      this.schedule.diskChanged(path, type);
    }
    this.schedule.changed();
    for (const open of this.documents.keys()) this.schedule.queue(open);
    // A file created is checked at idle as the open ones are; one that had diagnostics, too.
    if (type === FileChangeType.Created || this.published.has(path)) this.schedule.queue(path);
    this.schedule.typing();
  }

  /** A package.json or a lockfile changed: the commands messages name may be another package manager's now. */
  private runnerChanged(): void {
    const form = runner(this.root);
    if (form === this.form) return;
    this.form = form;
    this.published.republish();
  }

  /**
   * Gives the worker what is due, when it is free (no job and no question running): the module stage
   * of what was typed first, then a question whose texts it has, then the other stages (and the module
   * stage that sends a question's texts). A question of a text no longer the document's answers null
   * without being asked.
   */
  private pump(): void {
    this.dropStale();
    // Not trusted (`broken`): a question waits for no check, and answers nothing.
    if (this.broken) this.settleQuestions();
    if (this.state !== 'ready' || this.schedule.busy || this.asking || !this.checker.running || this.checker.stopping) return;
    const next = (moduleOnly: boolean) => this.schedule.next(this.documents, () => this.published.fileScope(), (path) => this.generated.has(path), moduleOnly);
    const question = this.questions.find((each) => this.sent(each) && (!each.everyText || this.wholeChecked()));
    const job = question ? next(true) : next(false);
    if (!job && question) {
      this.questions.splice(this.questions.indexOf(question), 1);
      this.asking = question;
      this.asked++;
      question.ask(() => {
        this.answered++;
        if (this.asking === question) this.asking = undefined;
        this.pump();
      });
      return;
    }
    if (!job) return;
    if (this.host.holdJobs) {
      this.schedule.held = job;
      this.host.notify('tactiql/held', { project: this.configFile, stage: job.stage, generation: job.generation });
      return;
    }
    this.checker.post(job);
  }

  /**
   * What the compiler's editor call (see `Questions`) answers for an open document, in the text of
   * this version only. It waits until the worker is free and has that text (a change not sent yet
   * goes with the module stage, which may run now); a newer version, or the worker holding other
   * text, answers null, never what another text has there. No check is made for it, but for
   * references. Of the generated module, only what starts at a field's member (references,
   * definition). `signal`: cancelled before the worker is asked, it answers CANCELLED (as does one
   * a newer question of its kind and document replaces).
   *
   * References also wait for every other document's text and the files changed on disk, and for the
   * whole check of those texts (the one a save runs, its diagnostics published; asked for now when
   * none has): `readsAt` is then a lookup, and each place is in its file's text as the editor has it.
   * One any text changed under while the worker answered (a newer generation) is asked again, once,
   * in the new texts; then null.
   */
  ask<K extends QuestionKind>(document: Document, kind: K, question: Questions[K]['ask'], signal?: AbortSignal): Promise<Questions[K]['answer'] | null | typeof CANCELLED> {
    if (this.closed || (this.generated.has(document.path) && kind !== 'references' && kind !== 'definition')) return Promise.resolve(null);
    if (signal?.aborted) return Promise.resolve(CANCELLED);
    const everyText = kind === 'references';
    // Lenses resolved are of one lens each: only a newer ask of the same lens replaces one.
    const key = `${kind} ${document.uri} ${kind === 'lens' ? (question as Questions['lens']['ask']).name : ''}`;
    return new Promise((resolve) => {
      let again = everyText;
      const pending: PendingQuestion = {
        key,
        document,
        version: document.version,
        everyText,
        ask: (done) => {
          const generation = this.schedule.generation;
          void this.checker.ask(kind, document.path, document.text, question).then((found) => {
            if (found === undefined || !this.current(pending)) resolve(null);
            else if (everyText && generation !== this.schedule.generation) {
              if (again) {
                again = false;
                this.questions.push(pending);
                this.schedule.wholeNow();
              } else {
                resolve(null);
              }
            } else {
              resolve(found);
            }
            done();
          });
        },
        drop: () => resolve(null),
        cancel: () => resolve(CANCELLED),
      };
      // The editor moved on: the one of its kind and document that waits is replaced.
      const replaced = this.questions.findIndex((each) => each.key === key);
      if (replaced >= 0) this.questions.splice(replaced, 1)[0]!.cancel();
      this.questions.push(pending);
      if (everyText && !this.wholeChecked()) this.schedule.wholeNow();
      signal?.addEventListener('abort', () => {
        const at = this.questions.indexOf(pending);
        // Asked already: it runs to its end, and answers.
        if (at < 0) return;
        this.questions.splice(at, 1);
        pending.cancel();
      }, { once: true });
      this.schedule.hurry();
      this.pump();
    });
  }

  /**
   * The lenses of an open module (`lensesIn`), each followed on its line by the costs of its operations against the
   * operations snapshot at the base, as `tactiql diff` reads it: the first stage, or the second while the worker holds the
   * whole check (`runQuestion`). No costs without a snapshot or outside a git repository.
   */
  lenses(document: Document, signal?: AbortSignal): Promise<WireLens[] | null | typeof CANCELLED> {
    const cost = this.snapshot ? this.cost(this.snapshot) : undefined;
    return this.ask(document, 'lenses', cost ? { cost } : {}, signal);
  }

  private cost(snapshot: string): { base: string } | undefined {
    const head = headOf(this.root);
    if (!head) return undefined;
    if (this.base?.head !== head) {
      try {
        // A base without a snapshot: every request is new (editCost's `''`).
        this.base = { head, text: baseSnapshot(this.root, snapshot).text ?? '' };
      } catch {
        return undefined;
      }
    }
    return { base: this.base.text };
  }

  /** The URI a file is published under (its open document's, else its own). */
  uriOf(path: string): string {
    return this.published.uriOf(path);
  }

  /** Whether the worker holds the whole check of the texts it has: the last one published is of this generation. */
  private wholeChecked(): boolean {
    return this.wholeGeneration === this.schedule.generation;
  }

  /** Whether a question is still of the text the document has (its version, the document still open as it was). */
  private current(question: PendingQuestion): boolean {
    const { document } = question;
    if (document.version !== question.version || this.opened.get(document.path)?.get(document.uri) !== document) return false;
    // Another URI of the file is the one checked: this one is answered only while its text is the same.
    return this.documents.get(document.path)?.text === document.text;
  }

  /** Whether the worker has the texts a question is asked in. */
  private sent(question: PendingQuestion): boolean {
    const sent = (document: Document) => !document.overlaid || this.schedule.sentText(document.path) === document.text;
    if (!question.everyText) return sent(this.documents.get(question.document.path)!);
    return !this.schedule.unsent() && [...this.documents.values()].every(sent);
  }

  /** The questions of a text that is no longer the document's answer null, never asked. */
  private dropStale(): void {
    const stale = this.questions.filter((question) => !this.current(question));
    if (!stale.length) return;
    this.questions = this.questions.filter((question) => !stale.includes(question));
    for (const question of stale) question.drop();
  }

  private settleQuestions(): void {
    for (const question of this.questions) question.drop();
    this.questions = [];
  }

  /** For tests (`holdJobs`): starts the job that waits; with `fail`, the job throws that before it changes anything (see `Job.fail`). */
  releaseHeld(fail?: string): boolean {
    const job = this.schedule.held;
    if (!job || !this.checker.running) return false;
    this.schedule.held = undefined;
    this.checker.post(fail === undefined ? job : { ...job, fail });
    return true;
  }

  private finished(result: JobResult): void {
    this.retrying = false;
    // A result of an older text is dropped: its files are checked again on the newer one.
    const current = this.schedule.finished(result);
    // A module of the project changed on disk: any file may report something else, which the whole check says.
    if (result.projectChanged) this.schedule.wantFull();
    const uris = current ? this.published.publish(result) : [];
    const whole = this.wholeChecked();
    if (current && result.stage === 'full') this.wholeGeneration = result.generation;
    this.host.notify('tactiql/checked', { project: this.configFile, stage: result.stage, generation: result.generation, dropped: !current, cancelled: result.cancelled === true, uris, ms: Math.round(result.ms) });
    // The whole check is made: a fragment's and a mutation's lens resolve to their second stage now, the costs are the
    // second stage, and the hints that waited for it are known (`runQuestion`).
    if (!whole && this.wholeChecked()) this.host.refreshWhole();
    this.pump();
  }

  /**
   * A job failed. When its checker's process ended, a new worker checks every open document and the
   * whole project again. Otherwise the worker's compiler is on the texts before the job (an update
   * that throws rolls back, and the worker drops what the job left half done), so the job is given
   * again: its overlays leave what the schedule counts as sent, and its files, the files to read again
   * and the changes on disk go back to wait (`Schedule.again`). When a job fails again before any
   * finished (the same update refused again), no job runs until the next document event (`revive`),
   * and the user is told once.
   */
  private failed(message: Extract<FromWorker, { type: 'error' }>): void {
    const job = this.schedule.busy;
    this.schedule.busy = undefined;
    if (!message.ended && job) this.schedule.again(job);
    if (this.retrying) {
      this.broken = true;
      this.brokenEnded = message.ended;
      this.settleQuestions();
      this.host.error(this.say(`tactiql: the ${message.stage} check of ${this.configFile} failed again: ${message.message}. ` +
        'Diagnostics are not updated until a document changes, which checks again.'));
      return;
    }
    this.host.log(this.say(`tactiql: the ${message.stage} check of ${this.configFile} failed: ${message.message}`));
    this.retrying = true;
    if (message.ended) void this.restart();
    else this.pump();
  }

  /** Whether a change of the file starts it again (its config, schema, a tsconfig), wherever it is. */
  watches(path: string): boolean {
    return this.watched.has(path);
  }

  /** Whether it published diagnostics for a file. */
  publishes(path: string): boolean {
    return this.published.has(path);
  }

  /** The fixes of the diagnostics at a range of a file, as code actions (see `PublishedFiles.codeActions`). */
  codeActions(path: string, document: Document | undefined, range: Range, ids: ReadonlySet<number>): CodeAction[] {
    return this.published.codeActions(path, document, range, ids);
  }

  /** Applies a fix command's fix, if the files it edits are still the text it was made for (see `PublishedFiles.applyFix`). */
  applyFix(path: string, id: number): boolean {
    return this.published.applyFix(path, id);
  }

  /** The config, schema or tsconfig changed: a new compiler, the open documents checked again. */
  private restart(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.broken = false;
    // What the old compiler still finishes is of another config: dropped.
    this.schedule.changed();
    // Another config, schema or tsconfig: any file may report something else, which the whole check says.
    this.schedule.wantFull();
    return this.checker.restart(() => {
      for (const path of this.documents.keys()) this.schedule.queue(path);
      this.schedule.reset();
    });
  }

  /**
   * Stops the checker; what was published is cleared first, so that it does not clear what a new
   * project of the same config (a document opened while this one stops) publishes meanwhile.
   */
  async shutdown(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.settleQuestions();
    this.checker.close();
    this.schedule.stopTimers();
    clearTimeout(this.closeTimer);
    this.published.clear();
    await this.checker.stop();
    this.host.closed(this);
  }

  status() {
    return {
      configFile: this.configFile,
      state: this.state,
      backend: this.checker.backend,
      checkerPid: this.checker.checkerPid,
      generation: this.schedule.generation,
      documents: [...this.documents.keys()],
      watchdogsAtClose: this.checker.watchdogsAtClose,
      timersAtClose: this.checker.timersAtClose,
      interrupted: this.checker.interrupted,
      asked: this.asked,
      answered: this.answered,
    };
  }
}
