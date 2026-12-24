/**
 * The watchdog of the checker process: a request to the TypeScript checker is synchronous, so a checker that hangs would
 * block the compile forever, and no code of the compiler's own thread runs until it answers. A worker thread watches each
 * request while the compiler waits on it, and ends the checker (SIGKILL) when it is hung; the compile then stops with
 * `CheckerEnded` (checker-failure.ts), saying why.
 *
 * - Idle: a request pending while the checker uses (almost) no CPU and is never seen runnable, over a window of ticks (60
 *   by default, a tick about a second): it waits on something that will not come. A checker that is runnable but gets
 *   no core (a loaded machine) is starved, not hung: one read of it as runnable (`R`) in a window keeps that window from
 *   being idle. Only where the checker's CPU time and state can be read (`ps`); elsewhere only the ceiling ends it.
 * - Ceiling: a request on which the checker has used 600 s of CPU (an endless loop), counted from the settle tick. The
 *   longest request of a real project takes the checker under a second of CPU, so only a loop gets there, however
 *   loaded the machine is. Where the CPU time cannot be read, 600 ticks instead.
 * - Time is counted in the worker's ticks, not on the clock: a tick that comes late (the machine slept, or the process was
 *   stopped) restarts the idle window and counts as one tick, so a sleeping laptop never looks like a hang; a checker
 *   suspended with the machine uses no CPU meanwhile, so the ceiling does not move either.
 * - After 30 ticks one line goes to stderr: what is analysed, for how long, and the variable that sets the limit.
 * TACTIQL_CHECKER_TIMEOUT=<seconds> sets the ceiling (the idle window is a fifth of it, at least 30 s); 0 turns it off.
 */
import { Worker } from 'node:worker_threads';

/** The limits, in ticks and CPU seconds. */
export interface WatchLimits {
  /** Ticks without CPU progress that make a hang. */
  idleTicks: number;
  /** CPU seconds under which a window is idle. */
  idleCpu: number;
  /** CPU seconds of the checker on one request after which even a working checker is ended; ticks where they cannot be read. */
  ceiling: number;
  /** Ticks after which one line says the checker is slow. */
  warnTicks: number;
  /** Ticks into a request before CPU time is first read (a request this short is no question). */
  settleTicks: number;
}

export const DEFAULT_LIMITS: WatchLimits = { idleTicks: 60, idleCpu: 1, ceiling: 600, warnTicks: 30, settleTicks: 10 };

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
  const ceiling = Math.max(1, Math.round(seconds));
  return { ...DEFAULT_LIMITS, ceiling, idleTicks: Math.max(30, Math.round(ceiling / 5)), warnTicks: Math.min(DEFAULT_LIMITS.warnTicks, ceiling) };
}

/** One read of the checker: its CPU seconds, and whether it was runnable (running, or waiting for a core). */
export interface CheckerReading {
  cpu: number;
  runnable: boolean;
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
  /** Whether a read in the current idle window saw the checker runnable: then the window is not idle. */
  windowRan: boolean;
  /** CPU seconds when the request was first read: what it used since is counted to the ceiling and told in the slow-request line. */
  firstCpu: number | undefined;
  warned: boolean;
}

export const IDLE: WatchState = { request: 0, ticks: 0, windowTicks: 0, windowCpu: undefined, windowRan: false, firstCpu: undefined, warned: false };

export type WatchAction =
  | { kind: 'none' }
  | { kind: 'warn'; ticks: number; busy: boolean | undefined }
  /** `cpu`: the CPU seconds the checker used on the request since it was first read (undefined: never read). */
  | { kind: 'end'; reason: 'idle' | 'ceiling'; ticks: number; cpu: number | undefined };

/**
 * One tick of the watchdog: the request pending now (0: none), whether this tick came late (the machine slept), and a
 * read of the checker (`read()`, undefined when it cannot be read), asked at most once a tick, and only from the
 * settle tick on. Pure: the worker's loop and the tests call it the same way.
 */
export function watchTick(state: WatchState, request: number, late: boolean, read: () => CheckerReading | undefined, limits: WatchLimits): { state: WatchState; action: WatchAction } {
  // (No name from outside the function: the worker gets it as source.)
  const fresh: WatchState = { request, ticks: 0, windowTicks: 0, windowCpu: undefined, windowRan: false, firstCpu: undefined, warned: false };
  if (!request) return { state: { ...fresh, request: 0 }, action: { kind: 'none' } };
  const next: WatchState = state.request === request ? { ...state } : fresh;
  next.ticks++;
  let reading: CheckerReading | undefined;
  let asked = false;
  const now = () => {
    if (!asked) reading = read();
    asked = true;
    return reading;
  };
  // The idle window starts at this tick's read: from it on, the CPU the checker uses and whether it is ever runnable.
  const restart = () => {
    const at = now();
    next.windowTicks = 0;
    next.windowCpu = at?.cpu;
    next.windowRan = at?.runnable ?? false;
  };
  if (late) {
    // A sleep or a stop: what the checker did meanwhile says nothing about a hang. The idle window starts again here.
    if (next.ticks >= limits.settleTicks) restart();
    else next.windowTicks = 0;
    next.firstCpu ??= next.windowCpu;
  } else if (next.ticks === limits.settleTicks) {
    restart();
    next.firstCpu = next.windowCpu;
  } else if (next.ticks > limits.settleTicks) {
    const at = now();
    next.windowTicks++;
    if (at) next.firstCpu ??= at.cpu;
    // A read that fails ends the window: the next one that does not starts another.
    if (!at || next.windowCpu === undefined) restart();
    else if (at.runnable) next.windowRan = true;
  }
  // Once the CPU time was read, the ceiling is the CPU the checker used on the request (a read that fails moves nothing);
  // until then, and where it never can be, the ticks.
  const used = next.firstCpu === undefined ? undefined : (now()?.cpu ?? next.firstCpu) - next.firstCpu;
  if (used === undefined ? next.ticks >= limits.ceiling : used >= limits.ceiling) {
    return { state: next, action: { kind: 'end', reason: 'ceiling', ticks: next.ticks, cpu: used } };
  }
  if (next.windowCpu !== undefined && next.windowTicks >= limits.idleTicks) {
    const at = now()!;
    if (at.cpu - next.windowCpu < limits.idleCpu && !next.windowRan) {
      return { state: next, action: { kind: 'end', reason: 'idle', ticks: next.ticks, cpu: used } };
    }
    restart();
  }
  if (!next.warned && next.ticks >= limits.warnTicks) {
    next.warned = true;
    const at = next.firstCpu !== undefined ? now() : undefined;
    return { state: next, action: { kind: 'warn', ticks: next.ticks, busy: at === undefined || next.firstCpu === undefined ? undefined : at.cpu > next.firstCpu } };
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

/**
 * A read of the checker from what `ps -o time=,state=` prints (`0:01.25 R+`), or undefined. Runnable is `R` (running, or
 * waiting for a core); `S`, `I`, `U`, `D` wait on something, `T` is stopped. `cpuOf` is `parseCpuTime`, handed in (the
 * worker gets both as source).
 */
export function parseReading(text: string, cpuOf: (time: string) => number | undefined = parseCpuTime): CheckerReading | undefined {
  const [time = '', state = ''] = text.trim().split(/\s+/);
  const cpu = cpuOf(time);
  if (cpu === undefined || !/^[A-Z]/.test(state)) return undefined;
  return { cpu, runnable: state[0] === 'R' };
}

// The slots of the shared memory: the request pending (0: none), its place (an offset into `file`), what ended the
// checker (0: nothing; 1: idle; 2: the ceiling), the ticks it took and the CPU seconds it used (-1: not read), and the
// worker's own state (1: running, 2: stopping). Then two numbers for tests: the CPU seconds (manualCpu) and the clock
// in milliseconds (manual).
const REQUEST = 0;
const OFFSET = 1;
const ENDED = 2;
const ENDED_TICKS = 3;
const ENDED_CPU = 4;
const RUN = 5;
const TICK = 6;
const TAKEN = 7;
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
  /** Ticks only when the test says (`tick()`), on a clock the test moves (a jump of it is a sleep): for tests. */
  manual?: boolean;
  /** The CPU seconds of the child, instead of what `ps` says (tests; its state is still read): a shared slot the test sets, NaN for unreadable. */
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
  private readonly shared = new SharedArrayBuffer(SLOTS * 4 + 16 + FILE_BYTES);
  private readonly slots = new Int32Array(this.shared, 0, SLOTS);
  /** Tests: the CPU seconds (manualCpu) and the clock in milliseconds (manual). */
  private readonly numbers = new Float64Array(this.shared, SLOTS * 4, 2);
  private readonly file = new Uint8Array(this.shared, SLOTS * 4 + 16, FILE_BYTES);
  private readonly tickMs: number;
  private readonly worker: Worker;
  private request = 0;

  constructor(pid: number, options: WatchOptions) {
    Atomics.store(this.slots, RUN, 1);
    this.tickMs = options.tickMs ?? 1000;
    this.worker = new Worker(options.source ?? WORKER, {
      eval: true,
      workerData: { shared: this.shared, pid, limits: options.limits, tickMs: this.tickMs, lateMs: options.lateMs ?? 3000,
        manual: !!options.manual, manualCpu: !!options.manualCpu, watchTick: watchTick.toString(), parseCpuTime: parseCpuTime.toString(), parseReading: parseReading.toString(),
        isLate: isLate.toString(), fd: options.fd ?? 2, slots: { REQUEST, OFFSET, ENDED, ENDED_TICKS, ENDED_CPU, RUN, TICK, TAKEN, SLOTS },
        fileBytes: FILE_BYTES },
    });
    this.worker.unref();
    live++;
    this.worker.once('exit', () => this.release());
    // (Without a listener, a worker's error is thrown in the compiler's process.) The listener reads `onError` from the
    // watchdog, which `close()` clears: the worker and its listeners outlive `close()` until its thread is gone (seen when
    // the event loop runs), and `onError` holds what made the watchdog (a compiler).
    this.onError = options.onError;
    this.worker.on('error', (error) => {
      if (this.failed) return;
      this.failed = true;
      this.release();
      this.onError?.(error);
    });
  }

  private onError: ((error: Error) => void) | undefined;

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
    const cpu = Atomics.load(this.slots, ENDED_CPU);
    return `tactiql ended it: no answer for ${ticks} s${cpu >= 0 ? `, in which it used ${cpu} s of CPU` : ''}; TACTIQL_CHECKER_TIMEOUT=<seconds> gives it longer, 0 turns it off`;
  }

  /**
   * Tests: one tick, the CPU seconds the next read gives (NaN: unreadable), and the milliseconds on the clock since the
   * tick before (a tick's length unless said: more, and the worker takes it for a sleep as it does the clock's jump).
   */
  tick(cpu?: number, afterMs = this.tickMs): void {
    if (cpu !== undefined) this.numbers[0] = cpu;
    this.numbers[1] = this.numbers[1]! + afterMs;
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
    this.onError = undefined;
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
// An eval worker inherits --input-type=module from its host. These work in both module systems.
const { workerData } = process.getBuiltinModule('node:worker_threads');
const { execFileSync } = process.getBuiltinModule('node:child_process');
const { readFileSync, writeSync } = process.getBuiltinModule('node:fs');
const { shared, pid, limits, tickMs, lateMs, manual, manualCpu, fd, slots: S, fileBytes } = workerData;
const watchTick = (0, eval)('(' + workerData.watchTick + ')');
const parseCpuTime = (0, eval)('(' + workerData.parseCpuTime + ')');
const parseReading = (0, eval)('(' + workerData.parseReading + ')');
const isLate = (0, eval)('(' + workerData.isLate + ')');
const slots = new Int32Array(shared, 0, S.SLOTS);
const numbers = new Float64Array(shared, S.SLOTS * 4, 2);
const fileSlot = new Uint8Array(shared, S.SLOTS * 4 + 16, fileBytes);
// The checker's CPU seconds and state, from one \`ps\` (the test's CPU seconds in their place under manualCpu).
const read = () => {
  if (process.platform === 'win32') return undefined;
  let reading;
  try {
    reading = parseReading(execFileSync('ps', ['-o', 'time=,state=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }), parseCpuTime);
  } catch { return undefined; }
  if (!reading || !manualCpu) return reading;
  return Number.isNaN(numbers[0]) ? undefined : { cpu: numbers[0], runnable: reading.runnable };
};
const place = () => {
  const end = fileSlot.indexOf(0);
  const file = new TextDecoder().decode(fileSlot.slice(0, end < 0 ? fileSlot.length : end));
  if (!file) return undefined;
  const offset = Atomics.load(slots, S.OFFSET);
  if (offset < 0) return file;
  try {
    // The node's pos is in the text without a byte order mark, as the checker reads it.
    const text = readFileSync(file, 'utf8').replace(/^\\uFEFF/, '');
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
// (The test's clock under manual: a sleep is a jump of it, told the same way.)
const clock = () => manual ? numbers[1] : performance.now();
let last = clock();
for (;;) {
  if (manual) Atomics.wait(slots, S.TICK, seen);
  else Atomics.wait(slots, S.TICK, seen, tickMs);
  seen = Atomics.load(slots, S.TICK);
  if (Atomics.load(slots, S.RUN) !== 1) break;
  const now = clock();
  const late = isLate(last, now, tickMs, lateMs);
  last = now;
  const request = Atomics.load(slots, S.REQUEST);
  const out = watchTick(state, request, late, read, limits);
  state = out.state;
  if (out.action.kind === 'warn' && Atomics.load(slots, S.REQUEST) === request) {
    const where = place();
    const busy = out.action.busy === true ? 'the checker is working on it' : out.action.busy === false ? 'the checker uses no CPU' : 'the checker has not answered';
    try {
      writeSync(fd, 'tactiql: one request to the TypeScript checker has taken ' + out.action.ticks + ' s' + (where ? ' while analysing ' + where : '') +
        '; ' + busy + '. It is ended after ' + limits.ceiling + (out.action.busy === undefined ? ' s' : ' s of CPU on it') + ' (TACTIQL_CHECKER_TIMEOUT=<seconds> sets that, 0 never ends it).\\n');
    } catch {}
  }
  if (out.action.kind === 'end' && Atomics.load(slots, S.REQUEST) === request && ours()) {
    Atomics.store(slots, S.ENDED_TICKS, out.action.ticks);
    Atomics.store(slots, S.ENDED_CPU, out.action.cpu === undefined ? -1 : Math.round(out.action.cpu));
    Atomics.store(slots, S.ENDED, out.action.reason === 'idle' ? 1 : 2);
    try { process.kill(pid, 'SIGKILL'); } catch {}
    Atomics.add(slots, S.TAKEN, 1);
    break;
  }
  // (Counted once what the tick does is done: a test reads what it did when the count moves.)
  Atomics.add(slots, S.TAKEN, 1);
}
`;

