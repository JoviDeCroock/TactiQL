/**
 * The shared compiler of a build: Turbopack's loader workers ask one compiler process per owner
 * (the process that runs Turbopack) and mode, over a socket in a private directory. Here this
 * test stands in for Turbopack: a process it starts is the owner, and each fresh import of the
 * loader is a worker. Processes are counted by the ids the loader's trace gives, never by name.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { connect } from 'node:net';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compileLimit, lookUntil } from '../../../vitest.shared.ts';
import { runtimeStub } from '../../compiler/test/projectRuntime.ts';
import type { LoaderOptions, TracedCall } from '../src/loader.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'app');
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-next-shared-')));
const owners = new Set<ChildProcess>();

/** One project for every test: a query module and a module without operations. */
const root = join(scratch, 'project');
mkdirSync(join(root, 'src'), { recursive: true });
copyFileSync(join(fixture, 'schema.graphql'), join(root, 'schema.graphql'));
copyFileSync(join(fixture, 'tsconfig.json'), join(root, 'tsconfig.json'));
copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
writeFileSync(
  join(root, 'src', 'viewer.ts'),
  `import { startQuery } from './graphql';\nexport function useName() { return startQuery().viewer?.name; }\n`,
);
writeFileSync(join(root, 'src', 'plain.ts'), `export const plain = 1;\n`);
const outside = join(scratch, 'outside.ts');
writeFileSync(
  outside,
  `import { startQuery } from './graphql';\nexport function useName() { return startQuery().viewer?.name; }\n`,
);
const options: LoaderOptions = { root, config: { schema: 'schema.graphql' } };

let trace: string;
let count = 0;
beforeEach(() => {
  trace = join(scratch, `trace-${++count}.jsonl`);
  vi.stubEnv('TACTIQL_NEXT_LOADER_TRACE', trace);
  vi.stubEnv('TACTIQL_NEXT_SHARED_COMPILER', '');
  vi.stubEnv('TACTIQL_NEXT_COMPILER_DIR', '');
  vi.stubEnv('TACTIQL_NEXT_COMPILER_OWNER', '');
  vi.stubEnv('TACTIQL_NEXT_BUILD_PID', '');
});
// A simulated worker has a fresh module graph, but shares this process.
// End its local sessions before a later test starts another set of workers.
const closeWorkers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closeWorkers.splice(0).map((close) => close()));
  for (const owner of owners) owner.kill('SIGKILL');
  owners.clear();
  vi.unstubAllEnvs();
});
afterAll(() => {
  for (const dir of [scratch, ...dirs]) rmSync(dir, { recursive: true, force: true });
});

/** A process that stands in for Turbopack's: the owner of a compiler process, until killed. */
function newOwner(): ChildProcess {
  const owner = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e9)'], { stdio: 'ignore' });
  owners.add(owner);
  return owner;
}

const dirs: string[] = [];
/** A private directory, as `withTactiql()` makes it: in the temporary directory itself, where a socket's path stays short. */
function privateDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tq-'));
  chmodSync(dir, 0o700);
  dirs.push(dir);
  return dir;
}

/** A loader worker: the loader as a process that imported it fresh has it. */
async function worker(): Promise<(file: string) => Promise<{ code?: string; error?: Error; warnings: string[] }>> {
  vi.resetModules();
  const loader = (await import('../src/loader.ts')).default;
  closeWorkers.push((await import('../src/session-host.ts')).closeSessions);
  return (file) =>
    new Promise((resolve) => {
      const warnings: string[] = [];
      loader.call(
        {
          resourcePath: file,
          mode: 'production',
          getOptions: () => options,
          async: () => (error: Error | null, code?: string) =>
            resolve({ ...(code !== undefined ? { code } : {}), ...(error ? { error } : {}), warnings }),
          addDependency: () => {},
          addContextDependency: () => {},
          emitWarning: (warning: Error) => void warnings.push(warning.message),
        },
        readFileSync(file, 'utf8'),
      );
    });
}

const calls = () =>
  existsSync(trace)
    ? readFileSync(trace, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as TracedCall)
        .filter((line) => 'file' in line)
    : [];
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** Looks every 100 ms until `check` holds; gives up after `ms` and as many looks (lookUntil's rule), so a stall does not use the wait up. */
async function until(check: () => boolean, what: string, ms = 15_000): Promise<void> {
  if (!(await lookUntil(check, (held) => held, { timeout: ms, every: 100 })))
    throw new Error(`not within ${ms / 1000} s and ${ms / 100} looks: ${what}`);
}
const sockets = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.sock')) : []);

describe('the shared compiler of a build', { timeout: compileLimit(2) }, () => {
  it("one compiler process for an owner's workers; it ends with its owner, killed, and takes its checker, socket and directory with it", async () => {
    const dir = privateDir();
    const owner = newOwner();
    vi.stubEnv('TACTIQL_NEXT_COMPILER_DIR', dir);
    vi.stubEnv('TACTIQL_NEXT_COMPILER_OWNER', String(owner.pid));
    const first = await worker();
    const second = await worker();
    const viewer = await first(join(root, 'src', 'viewer.ts'));
    expect(viewer.error).toBeUndefined();
    expect(viewer.code).toContain('viewer_useNameQuery');
    expect((await second(join(root, 'src', 'plain.ts'))).error).toBeUndefined();
    // A file that is not the project's comes back as it was, never compiled.
    expect((await second(outside)).code).toBe(readFileSync(outside, 'utf8'));
    const traced = calls();
    expect(traced).toHaveLength(3);
    const [server, ...others] = new Set(traced.map((call) => call.pid));
    expect(others).toEqual([]);
    expect(server).not.toBe(process.pid);
    const checkers = [...new Set(traced.map((call) => call.checker))];
    expect(checkers).toHaveLength(1);
    expect(sockets(dir)).toHaveLength(1);
    owner.kill('SIGKILL');
    await until(() => !alive(server!) && !alive(checkers[0]!), 'the compiler process and its checker ended');
    expect(existsSync(dir)).toBe(false);
  });

  it("the owner's parent killed (next dev's supervisor, which leaves its server running): once no request came for a while, the compiler process ends, and takes its checker, socket and directory with it", async () => {
    const dir = privateDir();
    // A supervisor that starts the owner, as `next dev` starts its server, and says its id.
    const supervisor = spawn(
      process.execPath,
      [
        '-e',
        "const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e9)'], { stdio: 'ignore' }); console.log(c.pid); setInterval(() => {}, 1e9);",
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
    owners.add(supervisor);
    const ownerPid = await new Promise<number>((resolve) =>
      supervisor.stdout!.once('data', (data: Buffer) => resolve(Number(String(data).trim()))),
    );
    vi.stubEnv('TACTIQL_NEXT_COMPILER_DIR', dir);
    vi.stubEnv('TACTIQL_NEXT_COMPILER_OWNER', String(ownerPid));
    // How long the compiler process waits for a request once the supervisor is gone (a minute by default).
    vi.stubEnv('TACTIQL_NEXT_COMPILER_ORPHAN_IDLE', '500');
    try {
      expect((await (await worker())(join(root, 'src', 'plain.ts'))).error).toBeUndefined();
      const [call] = calls();
      expect(call!.pid).not.toBe(process.pid);
      supervisor.kill('SIGKILL');
      await until(() => !alive(call!.pid) && !alive(call!.checker!), 'the compiler process and its checker ended');
      expect(alive(ownerPid), 'the owner, which the supervisor left running').toBe(true);
      expect(existsSync(dir)).toBe(false);
    } finally {
      process.kill(ownerPid, 'SIGKILL');
    }
  });

  it("requests that reach the compiler process after its build was killed (sent by the build's workers, read after): none is compiled, and the process ends", async () => {
    const dir = privateDir();
    // An owner whose parent has already left it, so that the system takes it as it is killed: gone at
    // once, as a killed build is, rather than a child of this test until the test notices.
    const launcher = spawn(
      process.execPath,
      [
        '-e',
        "const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e9)'], { stdio: 'ignore', detached: true }); c.unref(); console.log(c.pid);",
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const ownerPid = await new Promise<number>((resolve) =>
      launcher.stdout!.once('data', (data: Buffer) => resolve(Number(String(data).trim()))),
    );
    vi.stubEnv('TACTIQL_NEXT_COMPILER_DIR', dir);
    vi.stubEnv('TACTIQL_NEXT_COMPILER_OWNER', String(ownerPid));
    try {
      const file = join(root, 'src', 'viewer.ts');
      expect((await (await worker())(file)).error).toBeUndefined();
      const [first] = calls();
      const socket = connect(join(dir, sockets(dir)[0]!));
      await new Promise((resolve) => socket.once('connect', resolve));
      socket.on('error', () => {});
      process.kill(ownerPid, 'SIGKILL');
      // Gone for the compiler process too, and written before its watch (once a second) can end it first.
      while (alive(ownerPid)) await new Promise((resolve) => setImmediate(resolve));
      // A compile can take seconds (a module the session has not seen yet): one for a build that has
      // ended keeps the process, its checker and its socket that much longer, for an answer nobody reads.
      const request = {
        file,
        code: readFileSync(file, 'utf8'),
        given: options,
        options,
        current: true,
        production: true,
      };
      socket.write(Array.from({ length: 6 }, (_, id) => `${JSON.stringify({ id, request })}\n`).join(''));
      await until(() => !alive(first!.pid) && !alive(first!.checker!), 'the compiler process and its checker ended');
      socket.destroy();
      expect(calls().length - 1, 'compiles after the build was killed').toBe(0);
      expect(existsSync(dir)).toBe(false);
    } finally {
      try {
        process.kill(ownerPid, 'SIGKILL');
      } catch {}
    }
  });

  it('two owners (two builds of the project at once): a compiler process each', async () => {
    const dir = privateDir();
    const servers: number[] = [];
    for (const owner of [newOwner(), newOwner()]) {
      vi.stubEnv('TACTIQL_NEXT_COMPILER_OWNER', String(owner.pid));
      vi.stubEnv('TACTIQL_NEXT_COMPILER_DIR', dir);
      expect((await (await worker())(join(root, 'src', 'plain.ts'))).error).toBeUndefined();
      servers.push(calls().at(-1)!.pid);
    }
    expect(new Set(servers).size).toBe(2);
    expect(sockets(dir)).toHaveLength(2);
    for (const owner of owners) owner.kill('SIGKILL');
    await until(() => servers.every((pid) => !alive(pid)), 'both compiler processes ended');
  });

  it('a worker asked to compile after its build was killed (Turbopack leaves its workers running) starts no compiler process and makes no directory', async () => {
    const temporary = privateDir();
    vi.stubEnv('TMPDIR', temporary);
    // withTactiql's directory, which went with the build.
    vi.stubEnv('TACTIQL_NEXT_COMPILER_DIR', join(temporary, 'tactiql-gone'));
    const owner = newOwner();
    vi.stubEnv('TACTIQL_NEXT_COMPILER_OWNER', String(owner.pid));
    const compile = await worker();
    owner.kill('SIGKILL');
    await until(() => !alive(owner.pid!), 'the build ended');
    const result = await compile(join(root, 'src', 'plain.ts'));
    expect(result.error?.message).toBe(
      `tactiql: the build this worker compiled for has ended (process ${owner.pid}); nothing is compiled for it.`,
    );
    expect(readdirSync(temporary)).toEqual([]);
    expect(calls()).toEqual([]);
  });

  it("a worker process that loads the loader only after its build was killed (its parent is then the system's first process) starts no compiler process either", async () => {
    const temporary = privateDir();
    const said = join(scratch, `orphan-${count}.json`);
    const script = join(scratch, `orphan-${count}.mjs`);
    // The worker: started by the build, it loads the shared compiler once its parent is gone.
    writeFileSync(
      script,
      [
        `import { renameSync, writeFileSync } from 'node:fs';`,
        `const build = process.ppid;`,
        `process.stdout.write('started');`,
        `while (process.ppid === build) await new Promise((resolve) => setTimeout(resolve, 20));`,
        `const { compileShared } = await import(${JSON.stringify(join(here, '..', 'src', 'shared-compiler.ts'))});`,
        `const file = ${JSON.stringify(join(root, 'src', 'plain.ts'))};`,
        `const options = ${JSON.stringify(options)};`,
        `let error;`,
        `try { await compileShared({ file, code: 'export const plain = 1;\\n', given: options, options, current: true, production: true }); } catch (thrown) { error = thrown.message; }`,
        // Under its name only once it is whole: the test reads it as soon as it is there.
        `writeFileSync(${JSON.stringify(`${said}.part`)}, JSON.stringify({ parent: process.ppid, error }));`,
        `renameSync(${JSON.stringify(`${said}.part`)}, ${JSON.stringify(said)});`,
        `process.exit(0);`,
      ].join('\n'),
    );
    vi.stubEnv('TMPDIR', temporary);
    vi.stubEnv('TACTIQL_NEXT_COMPILER_DIR', join(temporary, 'tactiql-gone'));
    const build = spawn(
      process.execPath,
      [
        '-e',
        `const worker = require('node:child_process').spawn(process.execPath, [${JSON.stringify(script)}], { stdio: ['ignore', 'pipe', 'inherit'] }); worker.stdout.once('data', () => process.stdout.write(String(worker.pid))); setInterval(() => {}, 1e9);`,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    owners.add(build);
    const workerPid = await new Promise<number>((resolve) =>
      build.stdout!.once('data', (data) => resolve(Number(String(data)))),
    );
    build.kill('SIGKILL');
    await until(() => existsSync(said), 'the worker compiled after its build ended');
    const { parent, error } = JSON.parse(readFileSync(said, 'utf8')) as { parent: number; error?: string };
    // On macOS and Linux without a subreaper, an orphan goes to the first process.
    expect(parent).toBe(1);
    expect(error).toBe(
      'tactiql: the build this worker compiled for has ended (process 1); nothing is compiled for it.',
    );
    expect(readdirSync(temporary)).toEqual([]);
    expect(calls()).toEqual([]);
    await until(() => !alive(workerPid), 'the worker ended');
  });

  it("a worker whose build was killed and which another process than the system's first took (a subreaper: systemd --user, tini) starts no compiler process: the process withTactiql ran in has ended", async () => {
    const dir = privateDir();
    // The worker's owner as a subreaper leaves it: alive, and not the system's first process.
    const subreaper = newOwner();
    // The process withTactiql ran in, which the build's SIGKILL ended.
    const build = newOwner();
    const buildPid = build.pid!;
    build.kill('SIGKILL');
    await until(() => !alive(buildPid), 'the build ended');
    vi.stubEnv('TACTIQL_NEXT_COMPILER_DIR', dir);
    vi.stubEnv('TACTIQL_NEXT_COMPILER_OWNER', String(subreaper.pid));
    vi.stubEnv('TACTIQL_NEXT_BUILD_PID', String(buildPid));
    vi.resetModules();
    const { compileShared } = await import('../src/shared-compiler.ts');
    const file = join(root, 'src', 'plain.ts');
    await expect(
      compileShared({
        file,
        code: readFileSync(file, 'utf8'),
        given: options,
        options,
        current: true,
        production: true,
      }),
    ).rejects.toThrow(
      `tactiql: the build this worker compiled for has ended (process ${buildPid}); nothing is compiled for it.`,
    );
    expect(sockets(dir)).toEqual([]);
    expect(calls()).toEqual([]);
  });

  it('a socket that a killed compiler process left behind is replaced', async () => {
    const dir = privateDir();
    const owner = newOwner();
    vi.stubEnv('TACTIQL_NEXT_COMPILER_DIR', dir);
    vi.stubEnv('TACTIQL_NEXT_COMPILER_OWNER', String(owner.pid));
    const { socketPathOf } = await import('../src/shared-compiler.ts');
    const socket = socketPathOf(dir, { options, production: true }, owner.pid!);
    // A process killed while it listened leaves its socket file: nothing answers on it.
    const left = spawn(
      process.execPath,
      ['-e', `require('node:net').createServer().listen(${JSON.stringify(socket)}, () => process.stdout.write('up'))`],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
    await new Promise((resolve) => left.stdout!.once('data', resolve));
    left.kill('SIGKILL');
    await until(() => !alive(left.pid!), 'the process that left the socket ended');
    expect(existsSync(socket)).toBe(true);
    const result = await (await worker())(join(root, 'src', 'plain.ts'));
    expect(result.error).toBeUndefined();
    expect(result.warnings).toEqual([]);
    expect(calls().at(-1)!.pid).not.toBe(process.pid);
    owner.kill('SIGKILL');
  });

  it('a compiler process that cannot listen: the warning says why, from its log, which goes with it', async () => {
    const dir = privateDir();
    const owner = newOwner();
    vi.stubEnv('TACTIQL_NEXT_COMPILER_DIR', dir);
    vi.stubEnv('TACTIQL_NEXT_COMPILER_OWNER', String(owner.pid));
    const { socketPathOf } = await import('../src/shared-compiler.ts');
    const socket = socketPathOf(dir, { options, production: true }, owner.pid!);
    // Something that is no socket is in its place, and cannot be removed as one.
    mkdirSync(socket);
    const result = await (await worker())(join(root, 'src', 'plain.ts'));
    expect(result.error).toBeUndefined();
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('the shared compiler cannot listen on ');
    expect(readdirSync(dir).filter((name) => name.endsWith('.log'))).toEqual([]);
    owner.kill('SIGKILL');
  });
});

describe('where the socket goes', { timeout: compileLimit(2) }, () => {
  it.each([
    ['open to other users', (dir: string) => chmodSync(dir, 0o755), 'is open to other users (mode 755)'],
    [
      'a link',
      (dir: string) => {
        const target = privateDir();
        rmSync(dir, { recursive: true });
        symlinkSync(target, dir);
      },
      'is a link',
    ],
  ])(
    "withTactiql's directory %s: refused, the workers compile on their own, and the build says why once",
    async (_, spoil, problem) => {
      const dir = privateDir();
      spoil(dir);
      vi.stubEnv('TACTIQL_NEXT_COMPILER_DIR', dir);
      vi.stubEnv('TACTIQL_NEXT_COMPILER_OWNER', String(newOwner().pid));
      // Where the build says it once: this user's own directory in the temporary directory.
      vi.stubEnv('TMPDIR', privateDir());
      const results = [
        await (await worker())(join(root, 'src', 'plain.ts')),
        await (await worker())(join(root, 'src', 'plain.ts')),
      ];
      expect(results.map((result) => result.error)).toEqual([undefined, undefined]);
      expect(results.flatMap((result) => result.warnings)).toEqual([expect.stringContaining(`${dir} ${problem}`)]);
      expect(results.flatMap((result) => result.warnings)[0]).toMatch(
        /^tactiql: the shared compiler of this build did not start \(.*\); this worker compiles with a type checker of its own, and the build uses more memory\.$/,
      );
      expect(new Set(calls().map((call) => call.pid))).toEqual(new Set([process.pid]));
      expect(sockets(dir)).toEqual([]);
    },
  );

  it("without withTactiql's directory: tactiql-<uid> in the temporary directory, made for this user only; refused when it is open to others", async () => {
    const temporary = privateDir();
    vi.stubEnv('TMPDIR', temporary);
    const owner = newOwner();
    vi.stubEnv('TACTIQL_NEXT_COMPILER_OWNER', String(owner.pid));
    const own = join(temporary, `tactiql-${process.getuid!()}`);
    const made = await (await worker())(join(root, 'src', 'plain.ts'));
    expect(made.warnings).toEqual([]);
    expect(sockets(own)).toHaveLength(1);
    owner.kill('SIGKILL');
    await until(() => sockets(own).length === 0, 'the socket went with the compiler process');
    // This user's directory stays (another build may use it); one open to others is refused.
    chmodSync(own, 0o775);
    vi.stubEnv('TACTIQL_NEXT_COMPILER_OWNER', String(newOwner().pid));
    const refused = await (await worker())(join(root, 'src', 'plain.ts'));
    expect(refused.warnings).toEqual([expect.stringContaining(`${own} is open to other users (mode 775)`)]);
    expect(calls().at(-1)!.pid).toBe(process.pid);
  });

  it("withTactiql's directory in a temporary directory of 62 bytes (macOS's, 48, and a test runner's own in it): the socket fits, and one compiler process serves", async () => {
    const base = privateDir();
    expect(base.length, 'a temporary directory shorter than the one this test stands for').toBeLessThan(61);
    const temporary = join(base, 't'.repeat(62 - base.length - 1));
    mkdirSync(temporary, { mode: 0o700 });
    vi.stubEnv('TMPDIR', temporary);
    const { buildDir } = await import('../src/shared-compiler.ts');
    const made = buildDir();
    if (!('dir' in made)) throw new Error(made.refused);
    vi.stubEnv('TACTIQL_NEXT_COMPILER_DIR', made.dir);
    const owner = newOwner();
    vi.stubEnv('TACTIQL_NEXT_COMPILER_OWNER', String(owner.pid));
    const result = await (await worker())(join(root, 'src', 'plain.ts'));
    expect(result.warnings).toEqual([]);
    expect(calls().at(-1)!.pid).not.toBe(process.pid);
    owner.kill('SIGKILL');
  });

  /** withTactiql's directory as a user's long temporary directory makes it: no socket path in it fits. */
  function longDir(): string {
    const dir = join(privateDir(), 'd'.repeat(120));
    mkdirSync(dir, { mode: 0o700 });
    return dir;
  }
  const checkers = () => new Set(calls().map((call) => call.checker));

  it('a socket path longer than a socket takes: the socket goes to tactiql-<uid> in /tmp instead, and the workers share one compiler process', async () => {
    vi.stubEnv('TACTIQL_NEXT_COMPILER_DIR', longDir());
    // /tmp, as the test has it.
    const short = privateDir();
    vi.stubEnv('TACTIQL_NEXT_COMPILER_SHORT_DIR', short);
    const owner = newOwner();
    vi.stubEnv('TACTIQL_NEXT_COMPILER_OWNER', String(owner.pid));
    const results = [
      await (await worker())(join(root, 'src', 'plain.ts')),
      await (await worker())(join(root, 'src', 'viewer.ts')),
    ];
    expect(results.flatMap((result) => result.warnings)).toEqual([]);
    expect(checkers().size, 'the checkers of two workers').toBe(1);
    expect(sockets(join(short, `tactiql-${process.getuid!()}`))).toHaveLength(1);
    owner.kill('SIGKILL');
  });

  it('a socket path longer than a socket takes, and tactiql-<uid> in /tmp refused: each worker compiles on its own, and the build says once why, with the byte count', async () => {
    const dir = longDir();
    vi.stubEnv('TACTIQL_NEXT_COMPILER_DIR', dir);
    const short = privateDir();
    const refused = join(short, `tactiql-${process.getuid!()}`);
    mkdirSync(refused);
    chmodSync(refused, 0o755);
    vi.stubEnv('TACTIQL_NEXT_COMPILER_SHORT_DIR', short);
    vi.stubEnv('TACTIQL_NEXT_COMPILER_OWNER', String(newOwner().pid));
    const results = [
      await (await worker())(join(root, 'src', 'plain.ts')),
      await (await worker())(join(root, 'src', 'viewer.ts')),
    ];
    const warnings = results.flatMap((result) => result.warnings);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(`the socket's path ${dir}/`);
    expect(warnings[0]).toMatch(/\.sock is 1\d\d bytes, more than the 103 a socket takes, and /);
    expect(warnings[0]).toContain(`${refused} is open to other users (mode 755)`);
    expect(checkers().size, 'the checkers of two workers').toBe(2);
  });

  /** A temporary directory this user cannot write in (a read-only TMPDIR). */
  function readOnlyDir(): string {
    const dir = privateDir();
    chmodSync(dir, 0o500);
    return dir;
  }
  /** withTactiql as next.config.ts calls it, in a fresh import: what it says, and the directory of the sockets it leaves to the workers. */
  async function configure(): Promise<{ warned: string[]; dir: string | undefined }> {
    vi.resetModules();
    const { withTactiql } = await import('../src/index.ts');
    const warned: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation((message: string) => void warned.push(message));
    try {
      withTactiql({}, { root, config: options.config });
    } finally {
      warn.mockRestore();
    }
    return { warned, dir: process.env.TACTIQL_NEXT_COMPILER_DIR || undefined };
  }

  it('withTactiql in a temporary directory this user cannot write in: its directory goes to /tmp instead, and the workers share one compiler process', async () => {
    const temporary = readOnlyDir();
    const short = privateDir();
    vi.stubEnv('TMPDIR', temporary);
    vi.stubEnv('TACTIQL_NEXT_COMPILER_SHORT_DIR', short);
    const { warned, dir } = await configure();
    expect(warned).toEqual([]);
    expect(dir).toMatch(new RegExp(`^${short}/tactiql-`));
    const owner = newOwner();
    vi.stubEnv('TACTIQL_NEXT_COMPILER_OWNER', String(owner.pid));
    const results = [
      await (await worker())(join(root, 'src', 'plain.ts')),
      await (await worker())(join(root, 'src', 'viewer.ts')),
    ];
    expect(results.flatMap((result) => result.warnings)).toEqual([]);
    expect(checkers().size, 'the checkers of two workers').toBe(1);
    expect(sockets(dir!)).toHaveLength(1);
    owner.kill('SIGKILL');
  });

  it('withTactiql where neither the temporary directory nor /tmp can be written in: it says once why, and each worker compiles on its own without a word', async () => {
    const temporary = readOnlyDir();
    const short = readOnlyDir();
    vi.stubEnv('TMPDIR', temporary);
    vi.stubEnv('TACTIQL_NEXT_COMPILER_SHORT_DIR', short);
    const { warned, dir } = await configure();
    expect(dir).toBeUndefined();
    expect(warned).toHaveLength(1);
    expect(warned[0]).toMatch(
      /^tactiql: the shared compiler of this build cannot start \(.*\); each worker compiles with a type checker of its own, and the build uses more memory\.$/,
    );
    expect(warned[0]).toContain(temporary);
    vi.stubEnv('TACTIQL_NEXT_COMPILER_OWNER', String(newOwner().pid));
    const results = [
      await (await worker())(join(root, 'src', 'plain.ts')),
      await (await worker())(join(root, 'src', 'viewer.ts')),
    ];
    expect(results.map((result) => result.error)).toEqual([undefined, undefined]);
    expect(results.flatMap((result) => result.warnings)).toEqual([]);
    expect(new Set(calls().map((call) => call.pid))).toEqual(new Set([process.pid]));
    expect(checkers().size, 'the checkers of two workers').toBe(2);
  });

  it("no compiler process started (TACTIQL_NEXT_COMPILER_DIR whose parent is missing): the marker of the build's one warning goes when the build's process ends", async () => {
    const temporary = privateDir();
    const own = join(temporary, `tactiql-${process.getuid!()}`);
    const missing = join(privateDir(), 'no-parent', 'missing');
    vi.stubEnv('TMPDIR', temporary);
    vi.stubEnv('TACTIQL_NEXT_COMPILER_DIR', missing);
    // The build's process: next.config calls withTactiql in it, and it runs Turbopack, whose workers' owner it is.
    const index = join(here, '..', 'src', 'index.ts');
    const build = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { withTactiql } from ${JSON.stringify(index)}; withTactiql({}, { root: ${JSON.stringify(root)} }); process.on('SIGTERM', () => process.exit(0)); process.stdout.write('up'); setInterval(() => {}, 1e9);`,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    owners.add(build);
    await new Promise((resolve) => build.stdout!.once('data', resolve));
    vi.stubEnv('TACTIQL_NEXT_COMPILER_OWNER', String(build.pid));
    const results = [
      await (await worker())(join(root, 'src', 'plain.ts')),
      await (await worker())(join(root, 'src', 'plain.ts')),
    ];
    expect(results.flatMap((result) => result.warnings)).toEqual([
      expect.stringContaining(`${missing} cannot be made`),
    ]);
    const markers = () => (existsSync(own) ? readdirSync(own).filter((name) => name.endsWith('.own')) : []);
    expect(markers()).toHaveLength(1);
    const exited = new Promise((resolve) => build.once('exit', resolve));
    build.kill('SIGTERM');
    await exited;
    expect(markers()).toEqual([]);
  });

  it('TACTIQL_NEXT_SHARED_COMPILER=0: each worker compiles on its own, without a word', async () => {
    vi.stubEnv('TACTIQL_NEXT_SHARED_COMPILER', '0');
    vi.stubEnv('TACTIQL_NEXT_COMPILER_DIR', privateDir());
    const result = await (await worker())(join(root, 'src', 'plain.ts'));
    expect(result.warnings).toEqual([]);
    expect(calls().map((call) => call.pid)).toEqual([process.pid]);
  });
});
