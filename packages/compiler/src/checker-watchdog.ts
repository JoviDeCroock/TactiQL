/**
 * The watchdog of the checker process: a request to the TypeScript checker is synchronous, so a checker that hangs would
 * block the compile forever, and no code of the compiler's own thread runs until it answers. A worker thread watches each
 * request while the compiler waits on it, and ends the checker (SIGKILL) when it is hung; the compile then stops with
 * `CheckerEnded` (checker-failure.ts), saying why.
 *
 * - Idle: a request pending while the checker uses (almost) no CPU, over a window of ticks (60 by default, a tick about a
 *   second): it waits on something that will not come. Only where the checker's CPU time can be read (`ps`).
 * - Ceiling: a request pending for 600 ticks even while the checker works (an endless loop).
 * - Time is counted in the worker's ticks, not on the clock: a tick that comes late (the machine slept, or the process was
 *   stopped) restarts the idle window and counts as one tick, so a sleeping laptop never looks like a hang.
 * - After 30 ticks one line goes to stderr: what is analysed, for how long, and the variable that sets the limit.
 * TACTIQL_CHECKER_TIMEOUT=<seconds> sets the ceiling (the idle window is a fifth of it, at least 30 s); 0 turns it off.
 */
import { Worker } from 'node:worker_threads';

/** The limits, in ticks. */
export interface WatchLimits {
  /** Ticks without CPU progress that make a hang. */
  idleTicks: number;
  /** CPU seconds under which a window is idle. */
  idleCpu: number;
  /** Ticks after which even a working checker is ended. */
  ceilingTicks: number;
  /** Ticks after which one line says the checker is slow. */
  warnTicks: number;
  /** Ticks into a request before CPU time is first read (a request this short is no question). */
  settleTicks: number;
}

export const DEFAULT_LIMITS: WatchLimits = { idleTicks: 60, idleCpu: 1, ceilingTicks: 600, warnTicks: 30, settleTicks: 10 };

/**
 * The limits TACTIQL_CHECKER_TIMEOUT sets: undefined when it turns the watchdog off (0), the defaults when unset. Any
 * value that is not a non-negative number is an error that names the variable.
 */
export function limitsOf(value: string | undefined): WatchLimits | undefined {
  if (value === undefined || value.trim() === '') return DEFAULT_LIMITS;
  const seconds = Number(value);
  if (!/^\s*\d+(\.\d+)?\s*$/.test(value) || !Number.isFinite(seconds)) {
    throw new Error(`tactiql: TACTIQL_CHECKER_TIMEOUT must be a number of seconds (0 turns the watchdog of the checker off), not "${value}".`);
  }
  if (seconds === 0) return undefined;
  const ceilingTicks = Math.max(1, Math.round(seconds));
  return { ...DEFAULT_LIMITS, ceilingTicks, idleTicks: Math.max(30, Math.round(ceilingTicks / 5)), warnTicks: Math.min(DEFAULT_LIMITS.warnTicks, ceilingTicks) };
}

/** What the watchdog keeps of the request it watches. */
export interface WatchState {
  /** The request's number (0: none pending). */
  request: number;
  /** Ticks it has been pending. */
  ticks: number;
  /** Ticks into the current idle window, and the checker's CPU seconds at its start (undefined: not read, or unreadable). */
  windowTicks: number;
  windowCpu: number | undefined;
  /** CPU seconds when the request was first read, to tell a busy checker in the slow-request line. */
  firstCpu: number | undefined;
  warned: boolean;
}

export const IDLE: WatchState = { request: 0, ticks: 0, windowTicks: 0, windowCpu: undefined, firstCpu: undefined, warned: false };

export type WatchAction =
  | { kind: 'none' }
  | { kind: 'warn'; ticks: number; busy: boolean | undefined }
  | { kind: 'end'; reason: 'idle' | 'ceiling'; ticks: number; cpuRead: boolean };

/**
 * One tick of the watchdog: the request pending now (0: none), whether this tick came late (the machine slept), and the
 * checker's CPU seconds, read only when asked (`cpu()`, undefined when it cannot be read). Pure: the worker's loop and the
 * tests call it the same way.
 */
export function watchTick(state: WatchState, request: number, late: boolean, cpu: () => number | undefined, limits: WatchLimits): { state: WatchState; action: WatchAction } {
  // (No name from outside the function: the worker gets it as source.)
  const fresh: WatchState = { request, ticks: 0, windowTicks: 0, windowCpu: undefined, firstCpu: undefined, warned: false };
  if (!request) return { state: { ...fresh, request: 0 }, action: { kind: 'none' } };
  let next: WatchState = state.request === request ? { ...state } : fresh;
  next.ticks++;
  if (late) {
    // A sleep or a stop: what the checker did meanwhile says nothing about a hang. The idle window starts again here.
    next.windowTicks = 0;
    next.windowCpu = next.ticks >= limits.settleTicks ? cpu() : undefined;
    next.firstCpu ??= next.windowCpu;
  } else if (next.ticks === limits.settleTicks) {
    next.windowCpu = cpu();
    next.firstCpu = next.windowCpu;
    next.windowTicks = 0;
  } else if (next.ticks > limits.settleTicks) {
    next.windowTicks++;
  }
  if (next.ticks >= limits.ceilingTicks) {
    return { state: next, action: { kind: 'end', reason: 'ceiling', ticks: next.ticks, cpuRead: next.windowCpu !== undefined } };
  }
  if (next.windowCpu !== undefined && next.windowTicks >= limits.idleTicks) {
    const now = cpu();
    if (now !== undefined && now - next.windowCpu < limits.idleCpu) {
      return { state: next, action: { kind: 'end', reason: 'idle', ticks: next.ticks, cpuRead: true } };
    }
    next = { ...next, windowTicks: 0, windowCpu: now };
  }
  if (!next.warned && next.ticks >= limits.warnTicks) {
    next.warned = true;
    const now = next.firstCpu !== undefined ? cpu() : undefined;
    return { state: next, action: { kind: 'warn', ticks: next.ticks, busy: now === undefined || next.firstCpu === undefined ? undefined : now > next.firstCpu } };
  }
  return { state: next, action: { kind: 'none' } };
}

/**
 * Whether a tick came late: more than `lateMs` after it was due. A machine that slept, or a process that was stopped,
 * gives one such tick, whatever the gap. Pure, as `watchTick`: the worker and the tests call it the same way.
 */
export function isLate(previous: number, now: number, tickMs: number, lateMs: number): boolean {
  return now - previous > tickMs + lateMs;
}

/** CPU seconds from what `ps -o time=` prints (`[[dd-]hh:]mm:ss[.cc]`), or undefined. */
export function parseCpuTime(text: string): number | undefined {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:[.,]\d+)?)$/.exec(text.trim());
  if (!match) return undefined;
  const [, days = '0', hours = '0', minutes = '0', seconds = '0'] = match;
  return ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds.replace(',', '.'));
}

// The slots of the shared memory: the request pending (0: none), its place (an offset into `file`), what ended the
// checker (0: nothing; 1: idle; 2: the ceiling), the ticks it took, and the worker's own state (1: running, 2: stopping).
const REQUEST = 0;
const OFFSET = 1;
const ENDED = 2;
const ENDED_TICKS = 3;
const ENDED_CPU = 4;
const RUN = 5;
const TICK = 6;
const TAKEN = 7;
const LATE = 8;
const SLOTS = 10;
const FILE_BYTES = 4096;

let live = 0;

/** Watchdog workers running in this process (the plugins' tests check each compiler's ends with it). */
export function liveWatchdogs(): number {
  return live;
}

export interface WatchOptions {
  limits: WatchLimits;
  /** Milliseconds a tick lasts. */
  tickMs?: number;
  /** A tick later than this by more than this many milliseconds is a sleep. */
  lateMs?: number;
  /** Ticks only when the test says (`tick()`), at no time of the clock's: for tests. */
  manual?: boolean;
  /** The CPU seconds of the child, instead of `ps` (tests): a shared slot the test sets, NaN for unreadable. */
  manualCpu?: boolean;
  /** Where the slow-request line goes (a file descriptor): stderr unless a test says. */
  fd?: number;
  /** Told once when the worker fails after it started (its 'error'): the watchdog then watches nothing. */
  onError?: (error: Error) => void;
  /** Tests: the worker's code in place of the watchdog's own (a worker that fails). */
  source?: string;
}

/**
 * A watchdog over the checker at `pid`, or none where a worker thread cannot be started (Node's permission model without
 * --allow-worker, a host that refuses `eval` workers, a limit on threads): a compile goes on without it rather than fail
 * for its guard. A worker that fails later is let go the same way, and `lost` is told. Either is said once on stderr,
 * under TACTIQL_DEBUG only (`say`).
 */
export function startWatchdog(pid: number, options: WatchOptions, lost: () => void, say: (error: unknown) => void = sayWithout): Watchdog | undefined {
  try {
    return new Watchdog(pid, { ...options, onError: (error) => { say(error); lost(); } });
  } catch (error) {
    say(error);
    return undefined;
  }
}

let saidWithout = false;

/** The line under TACTIQL_DEBUG that the checker runs without a watchdog, once in a process. */
function sayWithout(error: unknown): void {
  const debug = process.env.TACTIQL_DEBUG;
  if (saidWithout || !debug || debug === '0') return;
  saidWithout = true;
  const why = error instanceof Error ? error.message : String(error);
  process.stderr.write(`tactiql: the TypeScript checker runs without its watchdog, so a request that hangs is not ended: its worker thread did not run: ${why}\n`);
}

/** A watchdog over one checker process. */
export class Watchdog {
  private readonly shared = new SharedArrayBuffer(SLOTS * 4 + 8 + FILE_BYTES);
  private readonly slots = new Int32Array(this.shared, 0, SLOTS);
  private readonly cpu = new Float64Array(this.shared, SLOTS * 4, 1);
  private readonly file = new Uint8Array(this.shared, SLOTS * 4 + 8, FILE_BYTES);
  private readonly worker: Worker;
  private request = 0;

  constructor(pid: number, options: WatchOptions) {
    Atomics.store(this.slots, RUN, 1);
    this.worker = new Worker(options.source ?? WORKER, {
      eval: true,
      workerData: { shared: this.shared, pid, limits: options.limits, tickMs: options.tickMs ?? 1000, lateMs: options.lateMs ?? 3000,
        manual: !!options.manual, manualCpu: !!options.manualCpu, watchTick: watchTick.toString(), parseCpuTime: parseCpuTime.toString(),
        isLate: isLate.toString(), fd: options.fd ?? 2, slots: { REQUEST, OFFSET, ENDED, ENDED_TICKS, ENDED_CPU, RUN, TICK, TAKEN, LATE, SLOTS },
        fileBytes: FILE_BYTES },
    });
    this.worker.unref();
    live++;
    this.worker.once('exit', () => this.release());
    // (Without a listener, a worker's error is thrown in the compiler's process.)
    this.worker.on('error', (error) => {
      if (this.failed) return;
      this.failed = true;
      this.release();
      options.onError?.(error);
    });
  }

  private failed = false;

  private current: string | undefined;

  /**
   * The module being analysed and the place in it the analysis last asked the checker about (a node's `pos`, before its
   * leading trivia; -1 for none), for the slow-request line. Asked at every request: the module is written only when it
   * changes.
   */
  at(file: string | undefined, offset = -1): void {
    if (file !== this.current) {
      this.current = file;
      const bytes = new TextEncoder().encode(file ?? '');
      this.file.fill(0);
      this.file.set(bytes.subarray(0, Math.min(bytes.length, FILE_BYTES - 1)));
    }
    Atomics.store(this.slots, OFFSET, offset);
  }

  begin(): void {
    this.request = this.request >= 0x7ffffffe ? 1 : this.request + 1;
    Atomics.store(this.slots, REQUEST, this.request);
  }

  end(): void {
    Atomics.store(this.slots, REQUEST, 0);
  }

  /** Why the checker was ended by the watchdog, when it was: for `CheckerEnded`'s message. */
  ended(): string | undefined {
    const reason = Atomics.load(this.slots, ENDED);
    if (!reason) return undefined;
    const ticks = Atomics.load(this.slots, ENDED_TICKS);
    if (reason === 1) return `tactiql ended it: no answer for ${ticks} s while it used no CPU, so it hung; TACTIQL_CHECKER_TIMEOUT=<seconds> sets the limit, 0 turns it off`;
    const cpuRead = Atomics.load(this.slots, ENDED_CPU) === 1;
    return `tactiql ended it: no answer for ${ticks} s${cpuRead ? ' while it kept working' : ''}; TACTIQL_CHECKER_TIMEOUT=<seconds> gives it longer, 0 turns it off`;
  }

  /** Tests: one tick, the CPU seconds the next read gives (NaN: unreadable), and whether it comes late (a sleep). */
  tick(cpu?: number, late = false): void {
    if (cpu !== undefined) this.cpu[0] = cpu;
    Atomics.store(this.slots, LATE, late ? 1 : 0);
    Atomics.add(this.slots, TICK, 1);
    Atomics.notify(this.slots, TICK);
  }

  /** Tests: the ticks the worker has taken. */
  taken(): number {
    return Atomics.load(this.slots, TAKEN);
  }

  /** Ends the worker; the same promise each time, settled once its thread is gone. */
  close(): Promise<number> {
    if (this.closing) return this.closing;
    Atomics.store(this.slots, RUN, 2);
    Atomics.add(this.slots, TICK, 1);
    Atomics.notify(this.slots, TICK);
    this.closing = this.worker.terminate().finally(() => this.release());
    return this.closing;
  }

  private closing: Promise<number> | undefined;

  private released = false;

  private release(): void {
    if (!this.released) live--;
    this.released = true;
  }
}

// The worker: plain JavaScript (it is evaluated, not imported), the tick function handed in as its source.
const WORKER = `
const { workerData } = require('node:worker_threads');
const { execFileSync } = require('node:child_process');
const { readFileSync, writeSync } = require('node:fs');
const { shared, pid, limits, tickMs, lateMs, manual, manualCpu, fd, slots: S, fileBytes } = workerData;
const watchTick = (0, eval)('(' + workerData.watchTick + ')');
const parseCpuTime = (0, eval)('(' + workerData.parseCpuTime + ')');
const isLate = (0, eval)('(' + workerData.isLate + ')');
const slots = new Int32Array(shared, 0, S.SLOTS);
const cpuSlot = new Float64Array(shared, S.SLOTS * 4, 1);
const fileSlot = new Uint8Array(shared, S.SLOTS * 4 + 8, fileBytes);
const readCpu = () => {
  if (manualCpu) return Number.isNaN(cpuSlot[0]) ? undefined : cpuSlot[0];
  if (process.platform === 'win32') return undefined;
  try {
    return parseCpuTime(execFileSync('ps', ['-o', 'time=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }));
  } catch { return undefined; }
};
const place = () => {
  const end = fileSlot.indexOf(0);
  const file = new TextDecoder().decode(fileSlot.slice(0, end < 0 ? fileSlot.length : end));
  if (!file) return undefined;
  const offset = Atomics.load(slots, S.OFFSET);
  if (offset < 0) return file;
  try {
    const text = readFileSync(file, 'utf8');
    // From the node's pos, past the spaces and comments before it.
    const trivia = /^(?:\\s|\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/)*/.exec(text.slice(offset))[0].length;
    const before = text.slice(0, offset + trivia).split('\\n');
    return file + ':' + before.length + ':' + (before[before.length - 1].length + 1);
  } catch { return file; }
};
// Still the process the compiler started: not exited (signal 0 fails) and not another process given its pid (its
// parent is this process).
const ours = () => {
  try { process.kill(pid, 0); } catch { return false; }
  if (process.platform === 'win32') return true;
  try {
    const parent = Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).trim());
    return parent === process.pid;
  } catch { return true; }
};
let state = watchTick(undefined, 0, false, () => undefined, limits).state;
// (From 0: a tick given before the worker started is taken too.)
let seen = 0;
let last = performance.now();
for (;;) {
  if (manual) Atomics.wait(slots, S.TICK, seen);
  else Atomics.wait(slots, S.TICK, seen, tickMs);
  seen = Atomics.load(slots, S.TICK);
  if (Atomics.load(slots, S.RUN) !== 1) break;
  const now = performance.now();
  const late = manual ? Atomics.load(slots, S.LATE) === 1 : isLate(last, now, tickMs, lateMs);
  last = now;
  const request = Atomics.load(slots, S.REQUEST);
  const out = watchTick(state, request, late, readCpu, limits);
  state = out.state;
  if (out.action.kind === 'warn' && Atomics.load(slots, S.REQUEST) === request) {
    const where = place();
    const busy = out.action.busy === true ? 'the checker is working on it' : out.action.busy === false ? 'the checker uses no CPU' : 'the checker has not answered';
    try {
      writeSync(fd, 'tactiql: one request to the TypeScript checker has taken ' + out.action.ticks + ' s' + (where ? ' while analysing ' + where : '') +
        '; ' + busy + '. It is ended after ' + limits.ceilingTicks + ' s (TACTIQL_CHECKER_TIMEOUT=<seconds> sets that, 0 never ends it).\\n');
    } catch {}
  }
  if (out.action.kind === 'end' && Atomics.load(slots, S.REQUEST) === request && ours()) {
    Atomics.store(slots, S.ENDED_TICKS, out.action.ticks);
    Atomics.store(slots, S.ENDED_CPU, out.action.cpuRead ? 1 : 0);
    Atomics.store(slots, S.ENDED, out.action.reason === 'idle' ? 1 : 2);
    try { process.kill(pid, 'SIGKILL'); } catch {}
    Atomics.add(slots, S.TAKEN, 1);
    break;
  }
  // (Counted once what the tick does is done: a test reads what it did when the count moves.)
  Atomics.add(slots, S.TAKEN, 1);
}
`;

