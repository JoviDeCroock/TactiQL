import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';
import { CheckerEnded } from '../src/checker-failure.ts';
import {
  DEFAULT_LIMITS, IDLE, Watchdog, isLate, limitsOf, liveWatchdogs, parseCpuTime, startWatchdog, watchTick, type WatchAction, type WatchLimits, type WatchState,
} from '../src/checker-watchdog.ts';

/** A scratch directory of the test running, removed after it. */
let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

const small: WatchLimits = { idleTicks: 3, idleCpu: 0.05, ceilingTicks: 20, warnTicks: 100, settleTicks: 2 };

/** Runs ticks through `watchTick` for one request: each tick's CPU seconds (NaN: unreadable) and whether it came late. */
function run(ticks: readonly { cpu: number; late?: boolean }[], limits: WatchLimits = small): WatchAction[] {
  let state: WatchState = IDLE;
  return ticks.map(({ cpu, late = false }) => {
    const out = watchTick(state, 1, late, () => (Number.isNaN(cpu) ? undefined : cpu), limits);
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
    expect(actions[4]).toEqual({ kind: 'end', reason: 'idle', ticks: 5, cpuRead: true });
  });

  it('does not end a checker that answers slowly while it works, until the ceiling', () => {
    const working = Array.from({ length: 30 }, (_, tick) => ({ cpu: tick * 0.1 }));
    const actions = run(working);
    expect(ends(actions)).toBe(20);
    expect(actions[19]).toEqual({ kind: 'end', reason: 'ceiling', ticks: 20, cpuRead: true });
  });

  it('ends a checker that spins at the ceiling', () => {
    expect(run(Array.from({ length: 30 }, (_, tick) => ({ cpu: tick })))[19]).toMatchObject({ kind: 'end', reason: 'ceiling' });
  });

  it('counts a tick that came late (the machine slept) as one tick and starts the idle window again', () => {
    // Without the sleep the end is at tick 5; the late tick 4 starts the window again, so it is at tick 7.
    const slept = [...steady(3), { cpu: 1, late: true }, ...steady(10)];
    expect(ends(run(slept))).toBe(7);
    // A request that spans a sleep of any length is still one tick nearer the ceiling, never more.
    const working = Array.from({ length: 30 }, (_, tick) => ({ cpu: tick, late: tick % 2 === 0 }));
    expect(ends(run(working))).toBe(20);
  });

  it('where the CPU time cannot be read, has no idle rule, only the ceiling', () => {
    const actions = run(steady(30, Number.NaN));
    expect(ends(actions)).toBe(20);
    expect(actions[19]).toEqual({ kind: 'end', reason: 'ceiling', ticks: 20, cpuRead: false });
  });

  it('says once that a request is slow, and whether the checker is working on it', () => {
    const actions = run(Array.from({ length: 12 }, (_, tick) => ({ cpu: tick })), { ...small, warnTicks: 4 });
    expect(actions.filter((action) => action.kind === 'warn')).toEqual([{ kind: 'warn', ticks: 4, busy: true }]);
  });

  it('starts again for each request, and stops counting when none is pending', () => {
    let state: WatchState = IDLE;
    for (let tick = 0; tick < 4; tick++) state = watchTick(state, 1, false, () => 1, small).state;
    expect(state.ticks).toBe(4);
    state = watchTick(state, 2, false, () => 1, small).state;
    expect(state).toMatchObject({ request: 2, ticks: 1 });
    expect(watchTick(state, 0, false, () => 1, small)).toEqual({ state: IDLE, action: { kind: 'none' } });
  });

  it('tells a late tick by the gap since the one before', () => {
    expect(isLate(0, 1000, 1000, 3000)).toBe(false);
    expect(isLate(0, 3999, 1000, 3000)).toBe(false);
    expect(isLate(0, 4001, 1000, 3000)).toBe(true);
    expect(isLate(0, 8 * 3600_000, 1000, 3000)).toBe(true);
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
    expect(DEFAULT_LIMITS).toMatchObject({ idleTicks: 60, ceilingTicks: 600, warnTicks: 30 });
    expect(limitsOf('0')).toBeUndefined();
    expect(limitsOf('1200')).toMatchObject({ ceilingTicks: 1200, idleTicks: 240, warnTicks: 30 });
    expect(limitsOf('100')).toMatchObject({ ceilingTicks: 100, idleTicks: 30 });
    expect(limitsOf('10')).toMatchObject({ ceilingTicks: 10, idleTicks: 30, warnTicks: 10 });
    expect(limitsOf(' 90.5 ')).toMatchObject({ ceilingTicks: 91 });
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
    for (const child of started.splice(0)) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });

  /** A child that says `ready` once it runs `code`. */
  const stand = (code: string) => new Promise<ChildProcess>((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', `process.stdout.write('ready\\n'); ${code}`], { stdio: ['ignore', 'pipe', 'ignore'] });
    started.push(child);
    child.once('error', reject);
    child.stdout!.once('data', () => resolve(child));
  });
  const cpuOf = (pid: number) => parseCpuTime(execFileSync('ps', ['-o', 'time=', '-p', String(pid)], { encoding: 'utf8' }))!;
  const watch = (pid: number, limits: WatchLimits, more: { manualCpu?: boolean; fd?: number } = {}) => {
    const watchdog = new Watchdog(pid, { limits, manual: true, ...more });
    watchdogs.push(watchdog);
    return watchdog;
  };
  /** One tick, and the wait until the worker took it (by its count, not by time). */
  const tick = async (watchdog: Watchdog, cpu?: number, late = false) => {
    const before = watchdog.taken();
    watchdog.tick(cpu, late);
    while (watchdog.taken() === before) await new Promise((resolve) => setTimeout(resolve, 2));
  };
  const exited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((resolve) => child.once('exit', resolve));

  it('kills a checker that stops answering without using CPU, and says so', { timeout: compileLimit(2) }, async () => {
    const child = await stand('setInterval(() => {}, 1000);');
    const watchdog = watch(child.pid!, small);
    watchdog.begin();
    for (let count = 1; count <= 4; count++) {
      await tick(watchdog);
      expect(watchdog.ended(), `tick ${count}`).toBeUndefined();
    }
    await tick(watchdog);
    expect(watchdog.ended()).toMatch(/^tactiql ended it: no answer for 5 s while it used no CPU, so it hung; TACTIQL_CHECKER_TIMEOUT=<seconds>/);
    await exited(child);
    expect(child.signalCode).toBe('SIGKILL');
  });

  it('lets a checker that works on a request go on until the ceiling, and then kills it', { timeout: compileLimit(3) }, async () => {
    const child = await stand('for (;;) {}');
    const watchdog = watch(child.pid!, { ...small, ceilingTicks: 12 });
    watchdog.begin();
    for (let count = 1; count < 12; count++) {
      // Each tick once the checker has used more CPU than the idle limit since the one before: counted, not timed.
      const cpu = cpuOf(child.pid!);
      while (cpuOf(child.pid!) - cpu < small.idleCpu * 2) await new Promise((resolve) => setTimeout(resolve, 10));
      await tick(watchdog);
      expect(watchdog.ended(), `tick ${count}`).toBeUndefined();
    }
    await tick(watchdog);
    expect(watchdog.ended()).toMatch(/^tactiql ended it: no answer for 12 s while it kept working; TACTIQL_CHECKER_TIMEOUT=<seconds> gives it longer/);
    await exited(child);
    expect(child.signalCode).toBe('SIGKILL');
  });

  it('where the CPU time cannot be read, ends the checker only at the ceiling', { timeout: compileLimit(2) }, async () => {
    const child = await stand('setInterval(() => {}, 1000);');
    const watchdog = watch(child.pid!, small, { manualCpu: true });
    watchdog.begin();
    for (let count = 1; count < 20; count++) await tick(watchdog, Number.NaN);
    expect(watchdog.ended()).toBeUndefined();
    await tick(watchdog, Number.NaN);
    expect(watchdog.ended()).toBe('tactiql ended it: no answer for 20 s; TACTIQL_CHECKER_TIMEOUT=<seconds> gives it longer, 0 turns it off');
    await exited(child);
  });

  it('starts the idle window again after a sleep', { timeout: compileLimit(2) }, async () => {
    const child = await stand('setInterval(() => {}, 1000);');
    const watchdog = watch(child.pid!, small, { manualCpu: true });
    watchdog.begin();
    // The clock paused (the machine asleep): no tick comes, whatever the time on the wall; the first one after comes late.
    for (const late of [false, false, false, true, false, false]) {
      if (late) await new Promise((resolve) => setTimeout(resolve, 300));
      expect(watchdog.ended()).toBeUndefined();
      await tick(watchdog, 1, late);
      expect(watchdog.ended()).toBeUndefined();
    }
    await tick(watchdog, 1);
    expect(watchdog.ended()).toMatch(/no answer for 7 s while it used no CPU/);
  });

  it('kills nothing while no request is pending, nor a process it did not start', { timeout: compileLimit(2) }, async () => {
    const child = await stand('setInterval(() => {}, 1000);');
    const watchdog = watch(child.pid!, small, { manualCpu: true });
    for (let count = 0; count < 25; count++) await tick(watchdog, 1);
    expect(watchdog.ended()).toBeUndefined();
    // A process that is not this one's child (its pid could have been reused): a grandchild.
    const shell = spawn('sh', ['-c', 'sleep 60 & echo $!; wait'], { stdio: ['ignore', 'pipe', 'ignore'] });
    started.push(shell);
    const grandchild = Number(await new Promise<string>((resolve) => shell.stdout!.once('data', (data) => resolve(String(data)))));
    try {
      const other = watch(grandchild, small, { manualCpu: true });
      other.begin();
      for (let count = 0; count < 25; count++) await tick(other, 1);
      expect(other.ended()).toBeUndefined();
      expect(() => process.kill(grandchild, 0)).not.toThrow();
    } finally {
      try { process.kill(grandchild, 'SIGKILL'); } catch {}
    }
  });

  it('writes one line about a slow request, with the place it was asking about', { timeout: compileLimit(2) }, async () => {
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
    expect(readFileSync(log, 'utf8')).toBe(`tactiql: one request to the TypeScript checker has taken 3 s while analysing ${module}:4:21; the checker uses no CPU. ` +
      'It is ended after 20 s (TACTIQL_CHECKER_TIMEOUT=<seconds> sets that, 0 never ends it).\n');
  });

  it('keeps no thread once closed', { timeout: compileLimit(2) }, async () => {
    const before = liveWatchdogs();
    const child = await stand('setInterval(() => {}, 1000);');
    const watchdog = new Watchdog(child.pid!, { limits: small });
    expect(liveWatchdogs()).toBe(before + 1);
    await watchdog.close();
    expect(liveWatchdogs()).toBe(before);
  });

  it('lets a worker that fails go: says so once, tells its compiler, releases its count, and its close still settles', { timeout: compileLimit(2) }, async () => {
    const before = liveWatchdogs();
    const said: string[] = [];
    let lost = 0;
    // (Its source replaced, the worker never looks at the pid.)
    const watchdog = startWatchdog(process.pid, { limits: small, source: 'throw new Error("refused")' }, () => lost++, (error) => said.push((error as Error).message));
    expect(watchdog).toBeDefined();
    await vi.waitFor(() => expect(lost).toBe(1), { timeout: compileLimit(1) });
    expect(said).toEqual(['refused']);
    expect(liveWatchdogs()).toBe(before);
    expect(watchdog!.ended()).toBeUndefined();
    await watchdog!.close();
    expect(liveWatchdogs()).toBe(before);
  });
});

// The fixture app, as checkerFailure.test.ts compiles it.
const app = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');

type Transport = Record<'requestSync' | 'requestBinarySync', (...args: unknown[]) => unknown> & { child?: { pid?: number } };
const transportOf = (compiler: Compiler) => (compiler as unknown as { api: { client: { transport: Transport } } }).api.client.transport;
const watchdogOf = (compiler: Compiler) => (compiler as unknown as { watchdog: Watchdog | undefined });

describe.each<BackendName>(['typescript', 'tsrs'])('the watchdog of a compiler on %s', (backend) => {
  const create = () => Compiler.create(resolveConfig({ root: app, schema: 'schema.graphql', backend }));
  const timeout = process.env.TACTIQL_CHECKER_TIMEOUT;
  afterEach(() => {
    if (timeout === undefined) delete process.env.TACTIQL_CHECKER_TIMEOUT;
    else process.env.TACTIQL_CHECKER_TIMEOUT = timeout;
  });

  it('ends a checker that stops answering in a module\'s analysis, says where it was, and stops the compile with why', async () => {
    const compiler = await create();
    const pid = transportOf(compiler).child!.pid!;
    dir = mkdtempSync(join(tmpdir(), 'tactiql-watchdog-'));
    const log = join(dir, 'stderr.txt');
    const fd = openSync(log, 'w');
    try {
      const file = compiler.sourceFiles().find((each) => each.endsWith('TodoList.tsx'))!;
      // The compiler's watchdog with ticks of 20 ms, and its line in a file: the limits are counted in ticks.
      const slot = watchdogOf(compiler);
      await slot.watchdog!.close();
      slot.watchdog = new Watchdog(pid, { limits: { idleTicks: 5, idleCpu: 0.05, ceilingTicks: 100_000, warnTicks: 3, settleTicks: 2 }, tickMs: 20, lateMs: 2000, fd });
      // Past the transform's first requests, into the module's analysis, the checker stops: it answers nothing and uses no CPU.
      let armed = 20;
      const transport = transportOf(compiler);
      for (const name of ['requestSync', 'requestBinarySync'] as const) {
        const send = transport[name]!.bind(transport);
        transport[name] = (...args: unknown[]) => {
          if (--armed === 0) process.kill(pid, 'SIGSTOP');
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
      expect((thrown as Error).message).toMatch(/^tactiql: the TypeScript checker process ended \(tactiql ended it: no answer for \d+ s while it used no CPU, so it hung; TACTIQL_CHECKER_TIMEOUT=<seconds> sets the limit, 0 turns it off\)/);
      expect(armed).toBeLessThanOrEqual(0);
      const line = readFileSync(log, 'utf8');
      expect(line).toContain(`tactiql: one request to the TypeScript checker has taken 3 s while analysing ${file}:`);
      expect(line).toMatch(/:\d+:\d+; the checker uses no CPU\. It is ended after 100000 s/);
      expect(line.split('\n')).toHaveLength(2);
    } finally {
      closeSync(fd);
      try { process.kill(pid, 'SIGKILL'); } catch {}
      const watchdog = watchdogOf(compiler).watchdog;
      compiler.close();
      await watchdog?.close();
    }
  }, compileLimit(5));

  it('keeps one watchdog thread per compiler and none once it is closed, and none under TACTIQL_CHECKER_TIMEOUT=0', async () => {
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
  }, compileLimit(8));

  it('compiles without its watchdog where a worker thread cannot be started, and says so only under TACTIQL_DEBUG', async () => {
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
      const flags = ['--permission', '--allow-fs-read=*', '--allow-fs-write=*', '--allow-child-process', '--no-warnings'];
      const out = spawnSync(process.execPath, [...flags, '--input-type=module', '-e', script], { encoding: 'utf8', env });
      return { status: out.status, stdout: out.stdout, said: out.stderr.split('\n').filter((line) => line.startsWith('tactiql:')) };
    };
    expect(compile('1')).toEqual({
      status: 0,
      stdout: 'compiled',
      said: ['tactiql: the TypeScript checker runs without its watchdog, so a request that hangs is not ended: its worker thread did not run: Access to this API has been restricted. Use --allow-worker to manage permissions.'],
    });
    expect(compile(undefined)).toEqual({ status: 0, stdout: 'compiled', said: [] });
  }, compileLimit(4));

  it('says a TACTIQL_CHECKER_TIMEOUT that is not a number of seconds before it starts the checker', async () => {
    process.env.TACTIQL_CHECKER_TIMEOUT = '10m';
    await expect(create()).rejects.toThrow('tactiql: TACTIQL_CHECKER_TIMEOUT must be a number of seconds (0 turns the watchdog of the checker off), not "10m".');
  }, compileLimit(2));
});
