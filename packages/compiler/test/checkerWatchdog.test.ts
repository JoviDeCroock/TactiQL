import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { setPriority, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { BuildSession, Compiler, resolveConfig, type BackendName } from '../src/index.ts';
import { CheckerEnded } from '../src/checker/checker-failure.ts';
import { runtimeStub } from './projectRuntime.ts';
import {
  DEFAULT_LIMITS,
  IDLE,
  Watchdog,
  isLate,
  limitsOf,
  liveWatchdogs,
  parseCpuTime,
  parseReading,
  startWatchdog,
  watchTick,
  type WatchAction,
  type WatchLimits,
  type WatchState,
} from '../src/checker/checker-watchdog.ts';

/** A scratch directory of the test running, removed after it. */
let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

/** A night with the lid closed, in milliseconds. */
const NIGHT = 8 * 3600_000 + 20 * 60_000;

const small: WatchLimits = { idleTicks: 3, idleCpu: 0.05, ceiling: 20, warnTicks: 100, settleTicks: 2 };

/**
 * Runs ticks through `watchTick` for one request: each tick's CPU seconds (NaN: unreadable), whether the checker is seen
 * runnable then, and whether the tick came late.
 */
function run(
  ticks: readonly { cpu: number; runnable?: boolean; late?: boolean }[],
  limits: WatchLimits = small,
): WatchAction[] {
  let state: WatchState = IDLE;
  return ticks.map(({ cpu, runnable = false, late = false }) => {
    const out = watchTick(state, 1, late, () => (Number.isNaN(cpu) ? undefined : { cpu, runnable }), limits);
    state = out.state;
    return out.action;
  });
}
const steady = (count: number, cpu = 1) => Array.from({ length: count }, () => ({ cpu }));
const ends = (actions: WatchAction[]) => actions.findIndex((action) => action.kind === 'end') + 1;

describe('the watchdog of the checker, tick by tick', () => {
  it('ends a request the checker does not answer while it uses no CPU, after the idle window', () => {
    const actions = run(steady(10));
    // CPU is first read at tick 2 (settle), the window is 3 ticks: the end is at tick 5.
    expect(ends(actions)).toBe(5);
    expect(actions[4]).toEqual({ kind: 'end', reason: 'idle', ticks: 5, cpu: 0 });
  });

  it("does not end a checker that works on a request, however many ticks it takes, until it used the ceiling's CPU on it", () => {
    // A tenth of a CPU second a tick (a loaded machine): 100 ticks are 10 s of CPU, under the ceiling of 20.
    expect(ends(run(Array.from({ length: 100 }, (_, tick) => ({ cpu: tick * 0.1 }))))).toBe(0);
    // One a tick (a loop): first read at tick 2, so 20 s of CPU at tick 22.
    const spinning = run(Array.from({ length: 40 }, (_, tick) => ({ cpu: tick })));
    expect(ends(spinning)).toBe(22);
    expect(spinning[21]).toEqual({ kind: 'end', reason: 'ceiling', ticks: 22, cpu: 20 });
  });

  it('counts a tick that came late (the machine slept) as one tick and starts the idle window again', () => {
    // Without the sleep the end is at tick 5; the late tick 4 starts the window again, so it is at tick 7.
    const slept = [...steady(3), { cpu: 1, late: true }, ...steady(10)];
    expect(ends(run(slept))).toBe(7);
    // A checker suspended with the machine uses no CPU meanwhile: the sleeps bring it no nearer the ceiling.
    const working = Array.from({ length: 40 }, (_, tick) => ({ cpu: tick, late: tick % 2 === 0 }));
    expect(ends(run(working))).toBe(22);
    // Where the CPU time cannot be read, a request that spans a sleep of any length is one tick nearer it, never more.
    expect(ends(run(Array.from({ length: 30 }, (_, tick) => ({ cpu: Number.NaN, late: tick % 2 === 0 }))))).toBe(20);
  });

  it('does not end a checker seen runnable in the window, however little CPU it got: it is starved, not hung', () => {
    // Runnable at tick 4 only: the window that ends at tick 5 is not idle; the next one (ticks 6 to 8) is.
    const once = [...steady(3), { cpu: 1, runnable: true }, ...steady(10)];
    expect(ends(run(once))).toBe(8);
    expect(run(once)[7]).toEqual({ kind: 'end', reason: 'idle', ticks: 8, cpu: 0 });
    // Runnable at every read and given no core: neither the idle rule nor the ceiling, which counts its CPU, ends it.
    expect(ends(run(Array.from({ length: 100 }, () => ({ cpu: 1, runnable: true }))))).toBe(0);
  });

  it('starts the idle window again after a read that fails', () => {
    // Unreadable at tick 4: the window starts again at tick 5, the next read, and ends idle at tick 8.
    expect(ends(run([...steady(3), { cpu: Number.NaN }, ...steady(10)]))).toBe(8);
  });

  it('where the CPU time cannot be read, has no idle rule, only the ceiling', () => {
    const actions = run(steady(30, Number.NaN));
    expect(ends(actions)).toBe(20);
    expect(actions[19]).toEqual({ kind: 'end', reason: 'ceiling', ticks: 20, cpu: undefined });
  });

  it('says once that a request is slow, and whether the checker is working on it', () => {
    const actions = run(
      Array.from({ length: 12 }, (_, tick) => ({ cpu: tick })),
      { ...small, warnTicks: 4 },
    );
    expect(actions.filter((action) => action.kind === 'warn')).toEqual([{ kind: 'warn', ticks: 4, busy: true }]);
  });

  it('starts again for each request, and stops counting when none is pending', () => {
    let state: WatchState = IDLE;
    const read = () => ({ cpu: 1, runnable: false });
    for (let tick = 0; tick < 4; tick++) state = watchTick(state, 1, false, read, small).state;
    expect(state.ticks).toBe(4);
    state = watchTick(state, 2, false, read, small).state;
    expect(state).toMatchObject({ request: 2, ticks: 1 });
    expect(watchTick(state, 0, false, read, small)).toEqual({ state: IDLE, action: { kind: 'none' } });
  });

  it('tells a late tick by the gap since the one before', () => {
    expect(isLate(0, 1000, 1000, 3000)).toBe(false);
    expect(isLate(0, 3999, 1000, 3000)).toBe(false);
    expect(isLate(0, 4001, 1000, 3000)).toBe(true);
    expect(isLate(0, 8 * 3600_000, 1000, 3000)).toBe(true);
  });

  it('reads the CPU time and the state ps prints: runnable only for R', () => {
    expect(parseReading('  0:01.25 R+\n')).toEqual({ cpu: 1.25, runnable: true });
    expect(parseReading('00:00:03 R')).toEqual({ cpu: 3, runnable: true });
    for (const state of ['S', 'Ss', 'I', 'U', 'D', 'T', 'Z'])
      expect(parseReading(`1:02:03 ${state}`), state).toEqual({ cpu: 3723, runnable: false });
    expect(parseReading('0:01.25')).toBeUndefined();
    expect(parseReading('')).toBeUndefined();
  });

  it('reads the CPU time ps prints', () => {
    expect(parseCpuTime('0:01.25\n')).toBe(1.25);
    expect(parseCpuTime('  12:03.50')).toBe(723.5);
    expect(parseCpuTime('1:02:03')).toBe(3723);
    expect(parseCpuTime('2-01:00:00')).toBe(176400);
    expect(parseCpuTime('')).toBeUndefined();
  });
});

describe('TACTIQL_CHECKER_TIMEOUT', () => {
  it('sets the ceiling in seconds and the idle window to a fifth of it, at least 30 seconds; 0 turns the watchdog off', () => {
    expect(limitsOf(undefined)).toEqual(DEFAULT_LIMITS);
    expect(limitsOf('')).toEqual(DEFAULT_LIMITS);
    expect(DEFAULT_LIMITS).toMatchObject({ idleTicks: 60, ceiling: 600, warnTicks: 30 });
    expect(limitsOf('0')).toBeUndefined();
    expect(limitsOf('1200')).toMatchObject({ ceiling: 1200, idleTicks: 240, warnTicks: 30 });
    expect(limitsOf('100')).toMatchObject({ ceiling: 100, idleTicks: 30 });
    expect(limitsOf('10')).toMatchObject({ ceiling: 10, idleTicks: 30, warnTicks: 10 });
    expect(limitsOf(' 90.5 ')).toMatchObject({ ceiling: 91 });
  });

  it('is an error naming the variable when it is not a non-negative number', () => {
    for (const value of ['-1', 'ten', '1e3', '10s', 'Infinity']) {
      expect(() => limitsOf(value), value).toThrow(/TACTIQL_CHECKER_TIMEOUT must be a number of seconds/);
    }
  });
});

describe('the watchdog over a stand-in checker', () => {
  const started: ChildProcess[] = [];
  const watchdogs: Watchdog[] = [];
  afterEach(async () => {
    for (const watchdog of watchdogs.splice(0)) await watchdog.close();
    for (const child of started.splice(0))
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });

  /** A child that says `ready` once it runs `code`. */
  const stand = (code: string) =>
    new Promise<ChildProcess>((resolve, reject) => {
      const child = spawn(process.execPath, ['-e', `process.stdout.write('ready\\n'); ${code}`], {
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      started.push(child);
      child.once('error', reject);
      child.stdout!.once('data', () => resolve(child));
    });
  const cpuOf = (pid: number) =>
    parseCpuTime(execFileSync('ps', ['-o', 'time=', '-p', String(pid)], { encoding: 'utf8' }))!;
  const watch = (pid: number, limits: WatchLimits, more: { manualCpu?: boolean; fd?: number } = {}) => {
    const watchdog = new Watchdog(pid, { limits, manual: true, ...more });
    watchdogs.push(watchdog);
    return watchdog;
  };
  /** One tick, and the wait until the worker took it (by its count, not by time); `afterMs` moves the test's clock. */
  const tick = async (watchdog: Watchdog, cpu?: number, afterMs?: number) => {
    const before = watchdog.taken();
    watchdog.tick(cpu, afterMs);
    while (watchdog.taken() === before) await new Promise((resolve) => setTimeout(resolve, 2));
  };
  const exited = (child: ChildProcess) =>
    child.exitCode !== null || child.signalCode !== null
      ? Promise.resolve()
      : new Promise((resolve) => child.once('exit', resolve));

  it('kills a checker that stops answering without using CPU, and says so', { timeout: compileLimit(2) }, async () => {
    const child = await stand('setInterval(() => {}, 1000);');
    const watchdog = watch(child.pid!, small);
    watchdog.begin();
    for (let count = 1; count <= 4; count++) {
      await tick(watchdog);
      expect(watchdog.ended(), `tick ${count}`).toBeUndefined();
    }
    await tick(watchdog);
    expect(watchdog.ended()).toMatch(
      /^tactiql ended it: no answer for 5 s while it used no CPU, so it hung; TACTIQL_CHECKER_TIMEOUT=<seconds>/,
    );
    await exited(child);
    expect(child.signalCode).toBe('SIGKILL');
  });

  it(
    "lets a checker that works on a request go on until it used the ceiling's CPU on it, and then kills it",
    { timeout: compileLimit(3) },
    async () => {
      const child = await stand('for (;;) {}');
      // A ceiling of three CPU seconds, counted from the settle tick (the second).
      const watchdog = watch(child.pid!, { ...small, ceiling: 3 });
      watchdog.begin();
      // Each tick once the checker has used a fifth of a CPU second more (more than the idle limit): counted, not timed.
      // The end comes within 2 + 15 ticks.
      for (let count = 1; !watchdog.ended(); count++) {
        expect(count, 'ticks').toBeLessThanOrEqual(18);
        const cpu = cpuOf(child.pid!);
        while (cpuOf(child.pid!) - cpu < 0.2) await new Promise((resolve) => setTimeout(resolve, 10));
        await tick(watchdog);
      }
      expect(watchdog.ended()).toMatch(
        /^tactiql ended it: no answer for \d+ s, in which it used [34] s of CPU; TACTIQL_CHECKER_TIMEOUT=<seconds> gives it longer/,
      );
      await exited(child);
      expect(child.signalCode).toBe('SIGKILL');
    },
  );

  it(
    'tells a checker that spins at low priority from one that sleeps, given the same CPU time: it ends only the one that sleeps',
    { timeout: compileLimit(2) },
    async () => {
      // The CPU seconds stand still for both (manualCpu), as for a checker that gets no core; the state is what ps reads.
      const spinning = await stand('for (;;) {}');
      setPriority(spinning.pid!, 19);
      const sleeping = await stand('setInterval(() => {}, 1000);');
      const starved = watch(spinning.pid!, small, { manualCpu: true });
      const waiting = watch(sleeping.pid!, small, { manualCpu: true });
      starved.begin();
      waiting.begin();
      for (let count = 1; count < 20; count++) {
        await tick(starved, 1);
        expect(starved.ended(), `tick ${count}`).toBeUndefined();
      }
      for (let count = 1; count <= 5; count++) await tick(waiting, 1);
      expect(waiting.ended()).toMatch(/^tactiql ended it: no answer for 5 s while it used no CPU, so it hung/);
      await exited(sleeping);
      expect(spinning.exitCode).toBeNull();
      expect(spinning.signalCode).toBeNull();
    },
  );

  it(
    'where the CPU time cannot be read, ends the checker only at the ceiling',
    { timeout: compileLimit(2) },
    async () => {
      const child = await stand('setInterval(() => {}, 1000);');
      const watchdog = watch(child.pid!, small, { manualCpu: true });
      watchdog.begin();
      // A night asleep at tick 10 is one tick: the end is still at tick 20.
      for (let count = 1; count < 20; count++) await tick(watchdog, Number.NaN, count === 10 ? NIGHT : undefined);
      expect(watchdog.ended()).toBeUndefined();
      await tick(watchdog, Number.NaN);
      expect(watchdog.ended()).toBe(
        'tactiql ended it: no answer for 20 s; TACTIQL_CHECKER_TIMEOUT=<seconds> gives it longer, 0 turns it off',
      );
      await exited(child);
    },
  );

  it(
    'does not end a checker suspended with the machine when it wakes: the jump of the clock starts the idle window again',
    { timeout: compileLimit(2) },
    async () => {
      const child = await stand('setInterval(() => {}, 1000);');
      const watchdog = watch(child.pid!, small, { manualCpu: true });
      watchdog.begin();
      // The machine asleep for a night at tick 4: no tick comes meanwhile, and the first one after finds the clock 8 h on.
      for (const after of [undefined, undefined, undefined, NIGHT, undefined, undefined]) {
        expect(watchdog.ended()).toBeUndefined();
        await tick(watchdog, 1, after);
        expect(watchdog.ended()).toBeUndefined();
      }
      await tick(watchdog, 1);
      expect(watchdog.ended()).toMatch(/no answer for 7 s while it used no CPU/);
    },
  );

  it(
    'kills nothing while no request is pending, nor a process it did not start',
    { timeout: compileLimit(2) },
    async () => {
      const child = await stand('setInterval(() => {}, 1000);');
      const watchdog = watch(child.pid!, small, { manualCpu: true });
      for (let count = 0; count < 25; count++) await tick(watchdog, 1);
      expect(watchdog.ended()).toBeUndefined();
      // A process that is not this one's child (its pid could have been reused): a grandchild.
      const shell = spawn('sh', ['-c', 'sleep 60 & echo $!; wait'], { stdio: ['ignore', 'pipe', 'ignore'] });
      started.push(shell);
      const grandchild = Number(
        await new Promise<string>((resolve) => shell.stdout!.once('data', (data) => resolve(String(data)))),
      );
      try {
        const other = watch(grandchild, small, { manualCpu: true });
        other.begin();
        for (let count = 0; count < 25; count++) await tick(other, 1);
        expect(other.ended()).toBeUndefined();
        expect(() => process.kill(grandchild, 0)).not.toThrow();
      } finally {
        try {
          process.kill(grandchild, 'SIGKILL');
        } catch {}
      }
    },
  );

  it(
    'writes one line about a slow request, with the place it was asking about',
    { timeout: compileLimit(2) },
    async () => {
      dir = mkdtempSync(join(tmpdir(), 'tactiql-watchdog-'));
      const module = join(dir, 'Page.tsx');
      const text = 'export function Page() {\n  return (\n    // the read\n    /* of a name */ viewer.name);\n}\n';
      writeFileSync(module, text);
      const log = join(dir, 'stderr.txt');
      const fd = openSync(log, 'w');
      try {
        const child = await stand('setInterval(() => {}, 1000);');
        const watchdog = watch(child.pid!, { ...small, warnTicks: 3, idleTicks: 50 }, { manualCpu: true, fd });
        // The node's pos is before its trivia: the place is where the node starts.
        watchdog.at(module, text.indexOf('return (') + 'return ('.length);
        watchdog.begin();
        for (let count = 0; count < 8; count++) await tick(watchdog, 1);
      } finally {
        closeSync(fd);
      }
      expect(readFileSync(log, 'utf8')).toBe(
        `tactiql: one request to the TypeScript checker has taken 3 s while analysing ${module}:4:21; the checker uses no CPU. ` +
          'It is ended after 20 s of CPU on it (TACTIQL_CHECKER_TIMEOUT=<seconds> sets that, 0 never ends it).\n',
      );
    },
  );

  it('keeps no thread once closed', { timeout: compileLimit(2) }, async () => {
    const before = liveWatchdogs();
    const child = await stand('setInterval(() => {}, 1000);');
    const watchdog = new Watchdog(child.pid!, { limits: small });
    expect(liveWatchdogs()).toBe(before + 1);
    await watchdog.close();
    expect(liveWatchdogs()).toBe(before);
  });

  it('takes a tick when the host evaluates code as an ES module', { timeout: compileLimit(1) }, () => {
    // The worker inherits --input-type from an editor or script using Node's stdin or -e.
    const url = new URL('../src/checker/checker-watchdog.ts', import.meta.url).href;
    const script = [
      `import { Watchdog, DEFAULT_LIMITS } from ${JSON.stringify(url)};`,
      `const watchdog = new Watchdog(process.pid, { limits: DEFAULT_LIMITS, manual: true, onError(error) { throw error; } });`,
      `watchdog.tick();`,
      `while (!watchdog.taken()) await new Promise(resolve => setTimeout(resolve, 10));`,
      `await watchdog.close();`,
    ].join('\n');
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      timeout: compileLimit(1),
    });
    expect(result.status, result.stderr).toBe(0);
  });

  it(
    'lets a worker that fails go: says so once, tells its compiler, releases its count, and its close still settles',
    { timeout: compileLimit(2) },
    async () => {
      const before = liveWatchdogs();
      const said: string[] = [];
      let lost = 0;
      // (Its source replaced, the worker never looks at the pid.)
      const watchdog = startWatchdog(
        process.pid,
        { limits: small, source: 'throw new Error("refused")' },
        () => lost++,
        (error) => said.push((error as Error).message),
      );
      expect(watchdog).toBeDefined();
      await vi.waitFor(() => expect(lost).toBe(1), { timeout: compileLimit(1) });
      expect(said).toEqual(['refused']);
      expect(liveWatchdogs()).toBe(before);
      expect(watchdog!.ended()).toBeUndefined();
      await watchdog!.close();
      expect(liveWatchdogs()).toBe(before);
    },
  );
});

// The fixture app, as checkerFailure.test.ts compiles it.
const app = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');

type Transport = Record<'requestSync' | 'requestBinarySync', (...args: unknown[]) => unknown> & {
  child?: { pid?: number };
};
const transportOf = (compiler: Compiler) =>
  (compiler as unknown as { api: { client: { transport: Transport } } }).api.client.transport;
const watchdogOf = (compiler: Compiler) => compiler as unknown as { watchdog: Watchdog | undefined };

describe.each<BackendName>(['typescript', 'tsrs'])('the watchdog of a compiler on %s', (backend) => {
  const create = () => Compiler.create(resolveConfig({ root: app, schema: 'schema.graphql', backend }));
  const timeout = process.env.TACTIQL_CHECKER_TIMEOUT;
  afterEach(() => {
    if (timeout === undefined) delete process.env.TACTIQL_CHECKER_TIMEOUT;
    else process.env.TACTIQL_CHECKER_TIMEOUT = timeout;
  });

  it(
    "ends a checker that stops answering in a module's analysis, says where it was, and stops the compile with why",
    async () => {
      const compiler = await create();
      const pid = transportOf(compiler).child!.pid!;
      dir = mkdtempSync(join(tmpdir(), 'tactiql-watchdog-'));
      const log = join(dir, 'stderr.txt');
      const fd = openSync(log, 'w');
      try {
        const file = compiler.sourceFiles().find((each) => each.endsWith('TodoList.tsx'))!;
        // Start the short watchdog only for the request we stop. A slow earlier
        // request can otherwise write a second warning before the simulated hang.
        const slot = watchdogOf(compiler);
        await slot.watchdog!.close();
        slot.watchdog = undefined;
        // Past the transform's first requests, into the module's analysis, the checker stops: it answers nothing and uses no CPU.
        let armed = 20;
        const transport = transportOf(compiler);
        for (const name of ['requestSync', 'requestBinarySync'] as const) {
          const send = transport[name]!.bind(transport);
          transport[name] = (...args: unknown[]) => {
            if (--armed === 0) {
              slot.watchdog = new Watchdog(pid, {
                limits: { idleTicks: 5, idleCpu: 0.05, ceiling: 100_000, warnTicks: 3, settleTicks: 2 },
                tickMs: 20,
                lateMs: 2000,
                fd,
              });
              process.kill(pid, 'SIGSTOP');
            }
            return send(...args);
          };
        }
        let thrown: unknown;
        try {
          compiler.transform(file);
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(CheckerEnded);
        expect((thrown as Error).message).toMatch(
          /^tactiql: the TypeScript checker process ended \(tactiql ended it: no answer for \d+ s while it used no CPU, so it hung; TACTIQL_CHECKER_TIMEOUT=<seconds> sets the limit, 0 turns it off\)/,
        );
        expect(armed).toBeLessThanOrEqual(0);
        const line = readFileSync(log, 'utf8');
        expect(line).toContain(`tactiql: one request to the TypeScript checker has taken 3 s while analysing ${file}:`);
        expect(line).toMatch(/:\d+:\d+; the checker uses no CPU\. It is ended after 100000 s/);
        expect(line.split('\n')).toHaveLength(2);
      } finally {
        closeSync(fd);
        try {
          process.kill(pid, 'SIGKILL');
        } catch {}
        const watchdog = watchdogOf(compiler).watchdog;
        compiler.close();
        await watchdog?.close();
      }
    },
    compileLimit(5),
  );

  it(
    'keeps one watchdog thread per compiler and none once it is closed, and none under TACTIQL_CHECKER_TIMEOUT=0',
    async () => {
      const before = liveWatchdogs();
      const first = await create();
      const second = await create();
      const watchdogs = [watchdogOf(first).watchdog, watchdogOf(second).watchdog];
      try {
        expect(liveWatchdogs()).toBe(before + 2);
      } finally {
        first.close();
        second.close();
      }
      expect(watchdogOf(first).watchdog).toBeUndefined();
      // (Its thread is gone once its close settles.)
      await Promise.all(watchdogs.map((watchdog) => watchdog!.close()));
      expect(liveWatchdogs()).toBe(before);
      process.env.TACTIQL_CHECKER_TIMEOUT = '0';
      const off = await create();
      try {
        expect(watchdogOf(off).watchdog).toBeUndefined();
        expect(liveWatchdogs()).toBe(before);
      } finally {
        off.close();
      }
    },
    compileLimit(8),
  );

  it('gives Node a turn to collect exited checkers between consecutive builds', async () => {
    const config = resolveConfig({ root: app, schema: 'schema.graphql', tsconfig: 'tsconfig.failure.json', backend });
    const exited: Promise<void>[] = [];
    const closing: Watchdog[] = [];
    let turns = 0;
    for (let i = 0; i < 4; i++) {
      const compiler = await Compiler.create(config, undefined, { writes: false });
      exited.push(compiler.checkerProcess()!.exited);
      closing.push(watchdogOf(compiler).watchdog!);
      compiler.close();
      // The OS may take longer to deliver an exit. Count opportunities to deliver
      // the events, independently of how quickly each checker and worker stops.
      setImmediate(() => {
        turns++;
      });
    }
    const between = turns;
    await Promise.all(exited);
    // (The tests after this one count the threads: none of these is left closing.)
    await Promise.all(closing.map((watchdog) => watchdog.close()));
    expect(between).toBe(3);
  });

  it(
    'ends the rejected checker and its watchdog when a config edit fails after startup',
    async () => {
      const config = resolveConfig({ root: app, schema: 'schema.graphql', tsconfig: 'tsconfig.failure.json', backend });
      const compiler = await Compiler.create(config, undefined, { writes: false });
      const before = liveWatchdogs();
      // A restart that throws hands no compiler to the host. Observe the process
      // Node starts during that synchronous call, while the first checker stays up.
      const children: ChildProcess[] = [];
      const observe = (event: unknown) => {
        children.push((event as { process: ChildProcess }).process);
      };
      const started = channel('child_process');
      try {
        started.subscribe(observe);
        try {
          expect(() => compiler.restart({ ...config, runtime: './TodoList' })).toThrow('does not export');
        } finally {
          started.unsubscribe(observe);
        }
        expect(children).toHaveLength(1);
        const child = children[0]!;
        await vi.waitFor(
          () => {
            expect(child.exitCode ?? child.signalCode).not.toBeNull();
            expect(liveWatchdogs()).toBe(before);
          },
          { timeout: compileLimit(1) },
        );
        const file = join(app, 'src', 'TodoList.tsx');
        expect(compiler.transform(file)?.operations[0]?.document).toContain('done');
      } finally {
        const watchdog = watchdogOf(compiler).watchdog;
        compiler.close();
        await watchdog?.close();
      }
    },
    compileLimit(3),
  );

  it(
    'compiles without its watchdog where a worker thread cannot be started, and says so only under TACTIQL_DEBUG',
    async () => {
      // Node's permission model without --allow-worker: `new Worker` throws there, in a process of its own.
      const index = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'index.ts')).href;
      const script = [
        `const { Compiler, resolveConfig } = await import(${JSON.stringify(index)});`,
        `const compiler = await Compiler.create(resolveConfig({ root: ${JSON.stringify(app)}, schema: 'schema.graphql', backend: ${JSON.stringify(backend)} }));`,
        `const file = compiler.sourceFiles().find((each) => each.endsWith('TodoList.tsx'));`,
        `process.stdout.write(compiler.transform(file).code.includes('todos') ? 'compiled' : 'not compiled');`,
        `compiler.close();`,
      ].join('\n');
      const compile = (debug: string | undefined) => {
        const env: NodeJS.ProcessEnv = { ...process.env, TACTIQL_DEBUG: debug };
        delete env.TACTIQL_CHECKER_TIMEOUT;
        if (debug === undefined) delete env.TACTIQL_DEBUG;
        const flags = [
          '--permission',
          '--allow-fs-read=*',
          '--allow-fs-write=*',
          '--allow-child-process',
          '--no-warnings',
        ];
        const out = spawnSync(process.execPath, [...flags, '--input-type=module', '-e', script], {
          encoding: 'utf8',
          env,
        });
        return {
          status: out.status,
          stdout: out.stdout,
          said: out.stderr.split('\n').filter((line) => line.startsWith('tactiql:')),
        };
      };
      expect(compile('1')).toEqual({
        status: 0,
        stdout: 'compiled',
        said: [
          'tactiql: the TypeScript checker runs without its watchdog, so a request that hangs is not ended: its worker thread did not run: Access to this API has been restricted. Use --allow-worker to manage permissions.',
        ],
      });
      expect(compile(undefined)).toEqual({ status: 0, stdout: 'compiled', said: [] });
    },
    compileLimit(4),
  );

  // Read before the checker is started: one backend.
  it.runIf(backend === 'typescript')(
    'says a TACTIQL_CHECKER_TIMEOUT that is not a number of seconds before it starts the checker',
    async () => {
      process.env.TACTIQL_CHECKER_TIMEOUT = '10m';
      await expect(create()).rejects.toThrow(
        'tactiql: TACTIQL_CHECKER_TIMEOUT must be a number of seconds (0 turns the watchdog of the checker off), not "10m".',
      );
    },
    compileLimit(2),
  );
});

// One checker: what keeps a closed compiler is the compiler's own (its watchdog's worker, a frame of reads), the same on
// both, and no answer of the checker's.
describe('a closed compiler', () => {
  /** Compilers of a module that reads schema data, each checked once, with a WeakRef to each. */
  const opened: Compiler[] = [];
  const refs: WeakRef<Compiler>[] = [];
  // (Made here, not in the test's own frame: a compiler a local of that frame still held would be kept by it.)
  async function open(root: string): Promise<void> {
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript' }));
    compiler.check();
    expect(watchdogOf(compiler).watchdog).toBeDefined();
    opened.push(compiler);
    refs.push(new WeakRef(compiler));
  }
  function closeEach(): void {
    for (const compiler of opened) compiler.close();
    opened.length = 0;
  }
  /** A project of one module that reads schema data (in `dir`, which the file's afterEach removes). */
  function project(): string {
    if (dir) return dir;
    dir = mkdtempSync(join(tmpdir(), 'tactiql-closed-'));
    mkdirSync(join(dir, 'src'));
    copyFileSync(runtimeStub, join(dir, 'src', 'runtime.d.ts'));
    for (const name of ['schema.graphql', 'tsconfig.json']) copyFileSync(join(app, name), join(dir, name));
    writeFileSync(
      join(dir, 'src', 'list.ts'),
      "import { startQuery } from './graphql';\nexport function List() { return startQuery().todos({ limit: 1 }).map((todo) => todo.text); }\n",
    );
    return dir;
  }
  function forcedGc(): () => void {
    setFlagsFromString('--expose-gc');
    return runInNewContext('gc') as () => void;
  }
  /** Sessions as a dev server's plugin holds them, each with its snapshot written once. */
  const sessions: BuildSession[] = [];
  async function startSession(root: string): Promise<void> {
    const session = new BuildSession({
      config: { root, schema: 'schema.graphql', backend: 'typescript', snapshot: true },
    });
    await session.start(root, { serve: true, production: false });
    session.writeSnapshot(); // (The second session finds the file as it would write it: it writes nothing, its tracker is made all the same.)
    sessions.push(session);
    refs.push(new WeakRef(session.compiler!));
  }
  afterEach(() => {
    sessions.length = 0;
    refs.length = 0;
  });

  it(
    'a failed start leaves no previous or partially opened compiler for the next build',
    { timeout: compileLimit(3) },
    async () => {
      const root = project();
      const schema = join(root, 'schema.graphql');
      const good = readFileSync(schema);
      const session = new BuildSession({ config: { schema: 'schema.graphql', backend: 'typescript' } });
      const mode = { serve: false, production: true };
      try {
        await session.start(root, mode);
        const previous = session.compiler!.checkerProcess()!;
        writeFileSync(schema, 'type Query {');
        await expect(session.start(root, mode)).rejects.toThrow('Syntax Error');
        expect(session.compiler).toBeUndefined();
        expect(session.failed).toBe(true);
        await previous.exited;
        writeFileSync(schema, good);

        // The checker is running already when the host enumerates what to watch.
        let opened: Compiler | undefined;
        const files = vi.spyOn(Compiler.prototype, 'missingPackages').mockImplementationOnce(function (this: Compiler) {
          opened = this;
          throw new Error('listing watched files failed');
        });
        try {
          await expect(session.start(root, mode)).rejects.toThrow('listing watched files failed');
          expect(session.compiler).toBeUndefined();
          await opened!.checkerProcess()!.exited;
        } finally {
          files.mockRestore();
        }

        await session.start(root, mode);
        expect(session.failed).toBe(false);
        expect(session.compiler!.check().operations[0]?.document).toContain('text');
      } finally {
        session.close();
      }
    },
  );

  it(
    'is let go at once: after close(), before the event loop runs, nothing it handed out holds it',
    { timeout: compileLimit(3) },
    async () => {
      // Was: the watchdog's worker, whose thread ends only when the event loop runs, held its 'error' listener, which held
      // the compiler; and a frame of reads shared by every compiler of the process held the first one's checker client,
      // which holds the compiler, for good. A host that closes compilers without turning the loop (a test, a CLI loop)
      // kept every one with its snapshot: 55 MB a step of the edit matrix, until the heap ran out.
      const gc = forcedGc();
      for (let n = 0; n < 3; n++) await open(project());
      // (A WeakRef keeps what it was made with until the job that made it ends: the loop runs once before the closes.)
      await new Promise((resolve) => setImmediate(resolve));
      closeEach();
      gc();
      expect(refs.filter((ref) => ref.deref()).length).toBe(0);
    },
  );
  it(
    'of a build session is let go with it, though the host still holds the closed session',
    { timeout: compileLimit(3) },
    async () => {
      // Was: the session's snapshot tracker held the compiler it was made with, and close() left it there. A host keeps a
      // closed session (Next's session host had a listener for the process's end on each one, a replaced one too).
      const gc = forcedGc();
      for (let n = 0; n < 2; n++) await startSession(project());
      expect(existsSync(join(project(), 'tactiql.operations.graphql'))).toBe(true);
      await new Promise((resolve) => setImmediate(resolve));
      for (const session of sessions) session.close({ manifest: false });
      gc();
      expect(sessions.length).toBe(2);
      expect(refs.filter((ref) => ref.deref()).length).toBe(0);
    },
  );
});
