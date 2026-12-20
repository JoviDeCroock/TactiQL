/**
 * The worker thread of a project and the checker process its compiler runs: started, restarted
 * when the project's config, schema or a tsconfig changes (or the checker ended), and stopped.
 *
 * A restart is single-flight: one asked while the old worker stops joins it, since the worker it
 * starts reads the files as they are then. A check that runs when the worker stops is not waited
 * for: its checker is ended by the pid the worker reported, and only while that pid is still a
 * child of this process.
 */
import { spawnSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import type { Position } from './text.ts';
import type { FromWorker, HoverAnswer, HoverAsk, Job, JobResult, Ready, ReferencesAnswer, ReferencesAsk } from './wire.ts';

export interface CheckerEvents {
  /** A line for the log (the worker's own error). */
  log(message: string): void;
  /** Whether a check runs that is not held (`holdJobs`): a stop cuts it short. */
  cutting(): boolean;
  ready(message: Ready): void;
  failed(message: string): void;
  result(result: JobResult): void;
  error(message: Extract<FromWorker, { type: 'error' }>): void;
  /** The worker ended on its own (or was terminated): the job it had is gone. */
  exited(): void;
}

export class Checker {
  state: 'starting' | 'ready' | 'failed' = 'starting';
  backend: string | undefined;
  checkerPid: number | undefined;
  /** Live watchdogs in the worker when it closed (0: none left running). */
  watchdogsAtClose: number | undefined;
  /** Timers that kept its worker alive when it closed (0: none; one would hold the shutdown's reply). */
  timersAtClose: number | undefined;
  /** Checks cut short: a restart or shutdown that found one running ended its checker. */
  interrupted = 0;

  private readonly configFile: string;
  private readonly root: string;
  private readonly events: CheckerEvents;
  private worker: Worker | undefined;
  /** Shut down: what the worker still sends is of no use, and no restart starts one. */
  private closed = false;
  private closing: Promise<void> | undefined;
  private restarting: Promise<void> | undefined;
  private release: (() => void) | undefined;
  /** Questions asked of the worker (hovers, references), by id: each is answered, or settled with nothing when the worker stops. */
  private readonly questions = new Map<number, (answer: HoverAnswer | ReferencesAnswer | undefined) => void>();
  private questionIds = 0;

  /** The generation the server is at, shared with each worker (see `Schedule.current`). */
  private readonly current: Int32Array;

  constructor(configFile: string, root: string, current: Int32Array, events: CheckerEvents) {
    this.configFile = configFile;
    this.root = root;
    this.current = current;
    this.events = events;
  }

  /** Whether a worker runs (it may still be starting). */
  get running(): boolean {
    return this.worker !== undefined;
  }

  /** Whether the worker stops (for a restart or a shutdown): it is given no job. */
  get stopping(): boolean {
    return this.closing !== undefined;
  }

  start(): void {
    this.state = 'starting';
    this.checkerPid = undefined;
    const url = new URL(import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js', import.meta.url);
    // The worker's console would be the server's stdout, which carries the protocol.
    const worker = new Worker(url, { workerData: { root: this.root, configFile: this.configFile, current: this.current }, stdout: true, stderr: true });
    worker.stdout.pipe(process.stderr);
    worker.stderr.pipe(process.stderr);
    worker.on('message', (message: FromWorker) => this.received(worker, message));
    worker.on('error', (error) => this.events.log(`tactiql: the checker of ${this.configFile} stopped: ${error.message}`));
    worker.on('exit', () => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      this.settleQuestions();
      // Ended on its own (or terminated): its checker is not closed by it.
      if (!this.release) endChecker(this.checkerPid);
      this.release?.();
      if (!this.closed) {
        this.state = 'failed';
        this.events.exited();
      }
    });
    this.worker = worker;
  }

  post(job: Job): void {
    this.worker?.postMessage(job);
  }

  /** A hover of the worker (see `runHover`), after the jobs given it before; nothing when no worker runs or it stops first. */
  async hover(file: string, text: string, position: Position): Promise<HoverAnswer['hover']> {
    return ((await this.ask({ type: 'hover', file, text, position })) as HoverAnswer | undefined)?.hover;
  }

  /** The references the worker finds (see `runReferences`), as for a hover. */
  async references(file: string, text: string, position: Position, declaration: boolean): Promise<ReferencesAnswer['locations']> {
    return ((await this.ask({ type: 'references', file, text, position, declaration })) as ReferencesAnswer | undefined)?.locations;
  }

  private ask(question: Omit<HoverAsk, 'id'> | Omit<ReferencesAsk, 'id'>): Promise<HoverAnswer | ReferencesAnswer | undefined> {
    const worker = this.worker;
    if (!worker || this.closed || this.closing) return Promise.resolve(undefined);
    const id = ++this.questionIds;
    return new Promise((resolve) => {
      this.questions.set(id, resolve);
      worker.postMessage({ ...question, id });
    });
  }

  private settleQuestions(): void {
    for (const resolve of this.questions.values()) resolve(undefined);
    this.questions.clear();
  }

  private received(worker: Worker, message: FromWorker): void {
    if (worker !== this.worker) return;
    if (message.type === 'closed') {
      this.watchdogsAtClose = message.watchdogs;
      this.timersAtClose = message.timers;
      return;
    }
    // Stopping (shut down, or for a restart): what it still finishes, or fails, is of no use.
    if (this.closed || this.closing) return;
    switch (message.type) {
      case 'ready':
        this.state = 'ready';
        this.backend = message.backend;
        this.checkerPid = message.checkerPid;
        this.events.ready(message);
        return;
      case 'failed':
        this.state = 'failed';
        this.events.failed(message.message);
        return;
      case 'result':
        this.events.result(message);
        return;
      case 'error':
        this.events.error(message);
        return;
      case 'hover':
      case 'references':
        this.questions.get(message.id)?.(message);
        this.questions.delete(message.id);
        return;
    }
  }

  /**
   * A new worker, once the one that runs has stopped; `reset` runs before it starts (the open
   * documents queued again). One asked once the new worker has started (it may have read the
   * files already) stops that one in turn.
   */
  restart(reset: () => void): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.restarting ??= (async () => {
      try {
        await this.stop();
      } finally {
        this.restarting = undefined;
      }
      // Shut down while the old one stopped.
      if (this.closed) return;
      reset();
      this.start();
    })();
    return this.restarting;
  }

  /** Shut down: what the worker sends from now on is dropped, and it is not started again. */
  close(): void {
    this.closed = true;
  }

  /**
   * Closes the worker and its checker. A check that runs is not waited for (what it finds is
   * dropped): its checker is ended at once, by the pid the worker reported, which fails the check;
   * the worker then closes as it does when idle. A worker that does not close in time is
   * terminated, its checker ended the same way.
   */
  stop(): Promise<void> {
    const worker = this.worker;
    if (!worker) return Promise.resolve();
    this.closing ??= new Promise<void>((resolve) => {
      const pid = this.checkerPid;
      const timer = setTimeout(() => {
        endChecker(pid);
        // A worker still loading its project has reported no pid, and its checker still ends: the
        // TypeScript library's sync channel (the same in typescript and tsrs) reads without
        // blocking and waits between reads with Atomics.wait, which the terminate interrupts. The
        // channel ends the child it spawned when the worker exits, and the pipes close. Without a
        // pid this depends on that channel, not on us. On Windows, endChecker ends nothing (it needs
        // `ps`), so there every checker ends only this way.
        void worker.terminate();
      }, 10_000);
      this.release = () => {
        clearTimeout(timer);
        this.release = undefined;
        this.closing = undefined;
        resolve();
      };
      worker.postMessage({ type: 'close' });
      // What it would still answer is dropped from now on.
      this.settleQuestions();
      if (this.events.cutting()) {
        this.interrupted++;
        endChecker(pid);
      }
    });
    return this.closing;
  }
}

/**
 * Ends a checker process this server started (a worker of it did), by the pid the worker
 * reported: only while that pid is still a child of this process, never by name.
 *
 * The parent is asked of `ps`. Where there is none (Windows) it is not known, and nothing is
 * ended: a restart or shutdown that finds a check running waits for that check to end, up to the
 * stop's limit (10 s), and a worker terminated at the limit leaves its checker to the TypeScript
 * library's channel to end (see `stop`). The server is not tested there yet.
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
