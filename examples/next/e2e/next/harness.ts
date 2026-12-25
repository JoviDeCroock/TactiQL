/**
 * The harness of the Next.js end-to-end test (`../next.test.ts`): what a run owns and puts back
 * (the journal of the files it edits, the servers it started, healed as a run starts), `next
 * build`, and `next start` and `next dev` on a free port; the example's GraphQL server (its log,
 * its todos, the comments it holds or fails); the waits, on this process's checks, on the
 * server's answers, and on a compile that keeps writing output; and the timings of each step.
 * Importing it heals what an earlier run left.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCall, type Traced } from '@tactiql/next/loader';
import { expect } from 'vitest';
import { lookUntil } from '../../../../vitest.shared';
import { GENERATED } from '../generated';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * The server's credentials in this test (the example's api sends them in `fetchOptions.headers`):
 * a token searched for in every page the servers answer, which must never contain it.
 */
export const MARKER = `tactiql-marker-${process.pid}-${Date.now()}`;
process.env.API_TOKEN = MARKER;
export const nextBin = join(root, 'node_modules', 'next', 'dist', 'bin', 'next');
export const tactiqlBin = join(root, 'node_modules', '@tactiql', 'cli', 'bin', 'tactiql.js');
/**
 * How long builds, servers and steps took, printed after the run and written as they come to
 * `.next-e2e-journal/timings.txt` (a test that times out keeps the steps it finished).
 */
export const TIMINGS = join(root, '.next-e2e-journal', 'timings.txt');
mkdirSync(dirname(TIMINGS), { recursive: true });
writeFileSync(TIMINGS, '');
export const timings = {
  lines: [] as string[],
  push(line: string) {
    this.lines.push(line);
    appendFileSync(TIMINGS, `${new Date().toISOString()} ${line}\n`);
  },
  join(separator: string) {
    return this.lines.join(separator);
  },
};
/** The test that runs now, for a line of `timings`. */
export const testName = () => `[${expect.getState().currentTestName ?? 'hook'}] `;

/** Runs one step of a test: how long it took goes to `timings`, and an error names the step. */
export async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  const started = Date.now();
  appendFileSync(TIMINGS, `${new Date().toISOString()} ${testName()}${name}: started\n`);
  try {
    return await run();
  } catch (error) {
    throw new Error(`${name}: ${(error as Error).message}`, { cause: error });
  } finally {
    timings.push(`${testName()}${name}: ${Date.now() - started}ms`);
  }
}

/*
 * What a run owns, and how a run puts back what an earlier one left: a run killed before its
 * `afterAll` (a sleep, a timeout, kill -9) leaves routes, edited modules, tsconfig.json entries,
 * Next.js's types of routes gone, and servers running, which made the next run fail. A run
 * starts by healing: it restores what the journal holds (the files it edited, as they were),
 * stops the servers it lists, and removes what it generates.
 */
/** The originals of the committed files a run changes, and the servers it started (gitignored, as `.next-e2e-*`). */
export const JOURNAL = join(root, '.next-e2e-journal');
const journalOf = (file: string) => join(JOURNAL, 'files', file.replaceAll('/', '__'));
const pidsDir = join(JOURNAL, 'pids');

/** Keeps a committed file's text before the run changes it, once. */
export function journal(file: string): void {
  const kept = journalOf(file);
  if (existsSync(kept)) return;
  mkdirSync(dirname(kept), { recursive: true });
  writeFileSync(kept, readFileSync(join(root, file), 'utf8'));
}

/** Puts a journaled file back as it was. */
export function unjournal(file: string): void {
  const kept = journalOf(file);
  if (!existsSync(kept)) return;
  writeFileSync(join(root, file), readFileSync(kept, 'utf8'));
  unlinkSync(kept);
}

/** A process and everything it started, deepest first (Next.js's server and its workers run under `next`). */
export function treeOf(pid: number): number[] {
  const children = new Map<number, number[]>();
  for (const line of execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n')) {
    const [child, parent] = line.trim().split(/\s+/).map(Number);
    children.set(parent!, [...(children.get(parent!) ?? []), child!]);
  }
  const all = [pid];
  for (let index = 0; index < all.length; index++) all.push(...(children.get(all[index]!) ?? []));
  return all.reverse();
}

/** The parent of a process, as `ps` says it; undefined once it ended. */
export function parentOf(pid: number): number | undefined {
  try {
    return Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' }).trim()) || undefined;
  } catch {
    return undefined;
  }
}

export const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

function killTree(pid: number): void {
  for (const each of treeOf(pid)) {
    try {
      process.kill(each, 'SIGKILL');
    } catch {}
  }
}

/**
 * Removes what a run generates, puts back the files the journal holds, and stops the servers it
 * lists: in that order, the files first (a run interrupted by Ctrl-C has a moment before Vitest
 * stops it, and its servers get the same signal).
 */
function release(): void {
  for (const path of GENERATED) rmSync(join(root, path), { recursive: true, force: true });
  const filesDir = join(JOURNAL, 'files');
  if (existsSync(filesDir)) for (const name of readdirSync(filesDir)) unjournal(name.replaceAll('__', '/'));
  // The servers a run started and left: only a `next` of this example, by its command.
  if (existsSync(pidsDir)) {
    for (const name of readdirSync(pidsDir)) {
      const pid = Number(name);
      let command = '';
      try {
        command = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
      } catch {}
      if (command.includes(nextBin)) killTree(pid);
      rmSync(join(pidsDir, name), { force: true });
    }
  }
}

function heal(): void {
  release();
  // A run of before the journal: its entries in tsconfig.json.
  const config = JSON.parse(readFileSync(join(root, 'tsconfig.json'), 'utf8')) as { include: string[] };
  const kept = config.include.filter((entry) => !entry.startsWith('.next-e2e-'));
  if (kept.length !== config.include.length) writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ ...config, include: kept }, null, 2) + '\n');
  // Next.js's types of routes the last run generated and removed: a build type-checks them.
  for (const dir of readdirSync(root).filter((name) => name.startsWith('.next-e2e-') && name !== '.next-e2e-journal')) {
    rmSync(join(root, dir, 'types'), { recursive: true, force: true });
    rmSync(join(root, dir, 'dev', 'types'), { recursive: true, force: true });
  }
  removeOwnTsconfigs();
}
heal();
// A run that ends without its afterAll leaves nothing either where this process still runs code:
// Ctrl-C (the worker gets SIGINT too), Vitest stopping its workers (SIGTERM), an exit. A signal
// to Vitest's main process alone ends this one by SIGKILL (Vitest's watchdog), as kill -9 and a
// sleep do: the next run's heal() puts that back. A signal goes on as it would have once this is done.
process.once('exit', release);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.once(signal, () => {
    release();
    process.kill(process.pid, signal);
  });
}

/** What `git status` says of the files a run touches, before it touches them: the same after it. */
const TOUCHED = ['src', 'tsconfig.json', 'tactiql.operations.graphql'];
export const status = () => execFileSync('git', ['status', '--porcelain', '--untracked-files=all', '--', ...TOUCHED], { cwd: root, encoding: 'utf8' });
export const statusBefore = status();

// Next.js adds its build directory's types to the tsconfig it reads: each build directory of the
// tests reads one of its own, which next.config.ts writes (git ignores it), and tsconfig.json stays
// as committed (TOUCHED).

/** The tsconfigs next.config.ts wrote for build directories of their own; made again by the next build that needs one. */
export function ownTsconfigs(): string[] {
  return readdirSync(root).filter((name) => /^tsconfig\.dist-.*\.json$/.test(name));
}
export function removeOwnTsconfigs(): void {
  for (const name of ownTsconfigs()) rmSync(join(root, name), { force: true });
}

interface Logged {
  operation: string;
  variables: Record<string, unknown>;
  persisted: boolean;
  query?: string;
  documentId?: string;
  /** Sent with the server's credentials: by a server component's api (not the HTML pass, not the browser). */
  credentials: boolean;
  /** The member it was sent as, if any. */
  member?: string;
  /** When the server took it (`Date.now()`). */
  at: number;
  /** For an answer in parts (`@defer`): the payloads sent so far. */
  payloads?: number;
}

export async function toggle(server: Server, id: string): Promise<void> {
  await fetch(`${server.url}/graphql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: `mutation e2e_toggle { toggleTodo(id: "${id}") { id status } }` }),
  });
}

/**
 * A port the system has free now (an ephemeral one, as \`listen(0)\` picks): not a fixed range,
 * which the e2e runs of other checkouts on the same machine use too. Taken between the check
 * and the server's start, \`serve\` starts again on another.
 */
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

/** A build directory named .next-e2e-cc-* is one of Cache Components, whose routes are the `*.cc.tsx` files (`next.config.ts`). */
/**
 * `TACTIQL_E2E`: the example's next.config.ts keeps the operations snapshot as it is (the
 * fixtures' operations must not reach it); `plain`, a server of the example as a developer runs it.
 */
export function env(distDir: string, { plain = false, env: extra = {} }: { plain?: boolean; env?: Record<string, string> } = {}): NodeJS.ProcessEnv {
  const { NODE_ENV: _, TACTIQL_E2E: __, TACTIQL_NEXT_LOADER_TRACE: ___, ...rest } = process.env;
  const cacheComponents = distDir.startsWith('.next-e2e-cc-') ? { TACTIQL_E2E_CACHE_COMPONENTS: '1' } : {};
  // TACTIQL_E2E makes next dev's compiles poll (next.config.ts); WATCHPACK_POLLING its route
  // watcher, which takes no options from the config: on macOS's file events a route added while
  // it ran answered 404 for 30 s with other processes writing many files.
  const polling = plain ? {} : { TACTIQL_E2E: '1', WATCHPACK_POLLING: '500' };
  return { ...rest, ...cacheComponents, ...polling, ...extra, NEXT_DIST_DIR: distDir, NEXT_TELEMETRY_DISABLED: '1' } as unknown as NodeJS.ProcessEnv;
}

/** Runs `next build`, returning its output; rejects with the output when it fails. */
export function build(bundler: Bundler, distDir: string, extra: Record<string, string> = {}): Promise<string> {
  const started = Date.now();
  // Next keeps `unstable_cache` and fetch entries in the build directory across builds: an
  // entry an earlier run stored would answer this one (a year's revalidate by default).
  rmSync(join(root, distDir, 'cache', 'fetch-cache'), { recursive: true, force: true });
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [nextBin, 'build', ...(bundler === 'webpack' ? ['--webpack'] : [])], { cwd: root, env: env(distDir, { env: extra }) });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('close', (code) => {
      timings.push(`${testName()}next build (${bundler}, ${distDir}): ${Date.now() - started}ms`);
      if (code === 0) resolve(output);
      else reject(new Error(`next build exited with ${code}:\n${output}`));
    });
  });
}

export interface Server {
  url: string;
  manifest: string;
  output(): string;
  stop(): Promise<void>;
}

export const running = new Set<Server>();
/** The `next dev` servers among them: one per test. */
export const runningDev = new Set<Server>();

/** What `GET /graphql?state` says of the example server: the comments held or failing, and the todos. */
export interface ServerState {
  held: boolean;
  failing: boolean;
  todos: string[];
  /** Answers in parts still open: neither ended nor cancelled by the caller. */
  open: number;
}

export async function stateOf(server: Server): Promise<ServerState> {
  return (await fetch(`${server.url}/graphql?state`)).json();
}

/** Toggles each todo whose status differs from `before` back. */
export async function toggleBack(server: Server, before: ServerState): Promise<void> {
  const status = (todos: string[]) => new Map(todos.map((todo) => [todo.split(' ')[0]!, todo.split(' ')[1]]));
  const was = status(before.todos);
  for (const [id, now] of status((await stateOf(server)).todos)) {
    if (!was.has(id) || was.get(id) === now) continue;
    await fetch(`${server.url}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: `mutation e2e_toggleBack { toggleTodo(id: "${id}") { id } }` }),
    });
  }
}

/**
 * Starts `next start` or `next dev` on a free port; stops only that process. Webpack's `next
 * dev` can miss a route directory created in the first seconds after it says it is ready (404
 * until a restart, with or without tactiql; more often on a loaded machine): a test writes the
 * routes it requests first before it starts the server, and changes them after.
 */
/**
 * A dev server's persistent cache (Turbopack's `<distDir>/dev/cache`), dropped when next.config.ts
 * or the built @tactiql/next changed since it was made, so that each test starts from what it
 * means to test. Turbopack runs cached loader tasks again with the options they were cached with
 * (e2e/upstream/turbopack-stale-loader-options); the loader no longer runs with those (see
 * `optionsVariable` in @tactiql/next), which the test of a change of withTactiql's options checks
 * over one cache (`keepCache`).
 */
function freshCacheOf(distDir: string): void {
  const hash = createHash('sha256');
  for (const file of [join(root, 'next.config.ts'), ...['index.js', 'loader.js', 'session-host.js'].map((name) => join(root, '..', '..', 'packages', 'next', 'dist', name))]) hash.update(readFileSync(file));
  const stamp = hash.digest('hex');
  // In the cache directory: next dev empties the rest of <distDir>/dev as it starts.
  const cache = join(root, distDir, 'dev', 'cache');
  const file = join(cache, 'tactiql-e2e-stamp');
  if (existsSync(file) && readFileSync(file, 'utf8') === stamp) return;
  rmSync(cache, { recursive: true, force: true });
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, stamp);
}

export async function serve(command: 'start' | 'dev', bundler: Bundler, distDir: string, options: { plain?: boolean; keepCache?: boolean; env?: Record<string, string>; shared?: boolean } = {}, attempt = 1): Promise<Server> {
  const port = await freePort();
  const started = Date.now();
  const args = [nextBin, command, '-p', String(port), ...(command === 'dev' && bundler === 'webpack' ? ['--webpack'] : [])];
  if (command === 'dev') {
    if (!options.keepCache) freshCacheOf(distDir);
  }
  const child: ChildProcess = spawn(process.execPath, args, { cwd: root, env: env(distDir, options) });
  // In the journal while it runs: a run killed before it stops this server stops it next time.
  mkdirSync(pidsDir, { recursive: true });
  const pidFile = join(pidsDir, String(child.pid));
  writeFileSync(pidFile, '');
  let output = '';
  child.stdout!.on('data', (chunk) => (output += chunk));
  child.stderr!.on('data', (chunk) => (output += chunk));
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  // What of the output journal has said: what came after it is said when the server stops.
  let said = 0;
  const server: Server = {
    url: `http://localhost:${port}`,
    manifest: join(root, distDir, 'tactiql', 'persisted-operations.json'),
    output: () => output,
    async stop() {
      if (running.has(server)) for (const line of nextSaid(output.slice(said))) timings.push(`${testName()}next ${command} (${bundler}) said: ${line}`);
      running.delete(server);
      runningDev.delete(server);
      // The whole tree: a webpack dev server's child outlived `next` for seconds, compiling
      // what the next test wrote (as a developer's server would, snapshot and all).
      const tree = child.exitCode === null ? treeOf(child.pid!) : [];
      if (child.exitCode === null) child.kill('SIGTERM');
      await exited;
      const deadline = Date.now() + 5_000;
      while (tree.some(alive) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
      for (const pid of tree.filter(alive)) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {}
      }
      rmSync(pidFile, { force: true });
    },
  };
  running.add(server);
  // A group's shared server outlives each test: its describe stops it.
  if (command === 'dev' && !options.shared) runningDev.add(server);
  // Ready when this child answers: a server of another process on the same port is not it.
  // Not within a fixed time, which a loaded machine exceeds (webpack's next dev at load 20):
  // first Next.js's own line that it listens, then a first answer of /graphql, which compiles
  // that route first and may take as long as the server keeps making progress (its output).
  await until(() => child.exitCode !== null || /Ready in/.test(output), 120_000, () => `next ${command} printed no "Ready in":\n${output}`);
  const readyStatus = options.plain ? 405 : 200;
  await untilProgress(async () => child.exitCode !== null || (await fetch(`${server.url}/graphql`)).status === readyStatus, () => output, { quiet: 60_000, cap: 180_000 - (Date.now() - started) });
  if (child.exitCode !== null) {
    await server.stop();
    // Another process took the port between the check and the start: once more, on another.
    if (/EADDRINUSE/.test(output) && attempt < 3) return serve(command, bundler, distDir, options, attempt + 1);
    throw new Error(`next ${command} exited with ${child.exitCode}:\n${output}`);
  }
  timings.push(`${testName()}next ${command} (${bundler}) ready: ${Date.now() - started}ms`);
  for (const line of nextSaid(output)) timings.push(`${testName()}next ${command} (${bundler}) said: ${line}`);
  said = output.length;
  return server;
}

/** Next.js's own lines of how long it took: its start (Ready in) and its compiles. */
function nextSaid(output: string): string[] {
  return output
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /Ready in|Compiled|compile:/.test(line) && /\d(\.\d+)?m?s\b/.test(line));
}

/**
 * Waits for a check of what this process holds (the page happy-dom runs here, a child's output or
 * exit, a file): `lookUntil`'s rule, a look every 100 ms, given up only after `timeout` ms and
 * `timeout / 100` looks, so a stall of this process does not use up the wait of the page's work.
 */
export async function until(check: () => boolean, timeout: number, describe: () => string = () => ''): Promise<void> {
  const passed = (): boolean => {
    try {
      return check();
    } catch {
      return false;
    }
  };
  if (!(await lookUntil(passed, (seen) => seen, { timeout, every: 100 }))) throw new Error(`Timed out. ${describe()}`);
}

/**
 * Waits for an answer of the server, on the clock: each look is a request the server answers, which
 * can take seconds while it compiles, so a count of looks would stretch the wait as much; and the
 * work waited for is the server's, in its own process, while a look still comes after any stall of
 * this one before the wait ends.
 */
export async function untilAnswered(check: () => Promise<boolean>, timeout: number, describe: () => string = () => ''): Promise<void> {
  const deadline = Date.now() + timeout;
  for (;;) {
    try {
      if (await check()) return;
    } catch {}
    if (Date.now() > deadline) throw new Error(`Timed out. ${describe()}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/**
 * `until`, with a deadline that runs from the last change of `output` (`quiet`) rather than
 * from the start, within `cap`.
 */
export async function untilProgress(check: () => Promise<boolean> | boolean, output: () => string, { quiet, cap }: { quiet: number; cap: number }): Promise<void> {
  const end = Date.now() + cap;
  let seen = output().length;
  let deadline = Date.now() + quiet;
  for (;;) {
    try {
      if (await check()) return;
    } catch {}
    if (output().length !== seen) {
      seen = output().length;
      deadline = Date.now() + quiet;
    }
    if (Date.now() > Math.min(deadline, end)) throw new Error(`Timed out (${Date.now() > end ? `${cap}ms in all` : `${quiet}ms without output`}). ${output()}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** What `wroteAfterScheduling` waits for, in words: which processes still owe a write of the snapshot, if any. */
export function writesOwed(lines: Traced[]): string {
  const owed = new Map<number, boolean>();
  for (const line of lines) {
    if (isCall(line)) {
      if (line.scheduled) owed.set(line.pid, true);
    } else if (owed.has(line.pid)) owed.set(line.pid, false);
  }
  if (!owed.size) return 'no call scheduled a write of the snapshot yet';
  const open = [...owed].filter(([, open]) => open).map(([pid]) => pid);
  return open.length ? `a write of the snapshot owed by process ${open.join(', ')}` : 'the snapshot written';
}

/** The lines of a `TACTIQL_NEXT_LOADER_TRACE` file (see @tactiql/next's loader). */
export function traced(file: string): Traced[] {
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Traced) : [];
}

export async function log(server: Server): Promise<Logged[]> {
  return (await fetch(`${server.url}/graphql`)).json();
}

export async function clear(server: Server): Promise<void> {
  await fetch(`${server.url}/graphql`, { method: 'DELETE' });
}

export const names = (entries: Logged[]) => entries.map((entry) => entry.operation);
/** What the log says of each operation, without the text or id it came with. */
export const calls = (entries: Logged[]) => entries.map(({ operation, variables, persisted }) => ({ operation, variables, persisted }));

/**
 * Requests a page of a dev server, which compiles it first: done once it answered, an error once
 * the server has printed nothing for a minute while it has not (a compile that stalled).
 */
export async function compiled(server: Server, path: string): Promise<void> {
  let done = false;
  let failed: unknown;
  void fetch(server.url + path)
    .then((response) => response.text())
    .then(
      () => (done = true),
      (error: unknown) => ((failed = error), (done = true)),
    );
  await untilProgress(() => done, server.output, { quiet: 60_000, cap: 600_000 });
  if (failed) throw failed;
}

/** Edits a module of the example for one test; `restore()` puts it back. */
export function edit(file: string, from: string, to: string): { restore(): void } {
  const path = join(root, file);
  const before = readFileSync(path, 'utf8');
  if (!before.includes(from)) throw new Error(`${file} lacks ${from}`);
  journal(file);
  writeFileSync(path, before.replace(from, to));
  return { restore: () => unjournal(file) };
}

export type Bundler = 'turbopack' | 'webpack';

/** The document the server received for todoById on a request of a page, and what the page answered. */
export async function visit(server: Server, path: string): Promise<{ status: number; html: string; document: string | undefined }> {
  await clear(server);
  const response = await fetch(server.url + path);
  const html = await response.text();
  const entry = (await log(server)).find((entry) => entry.operation === 'queries_todoByIdQuery');
  // next dev sends the document itself. A request by id belongs to this server's build, even
  // on a fresh checkout where no production build has written a manifest at the project root.
  const document = entry?.query ?? (entry?.documentId ? JSON.parse(readFileSync(server.manifest, 'utf8'))[entry.documentId] : undefined);
  return { status: response.status, html, document };
}

/** The example server holds the todos' comments (what a `<Later>` of the fixtures defers) until `releaseParts`. */
export const holdParts = (server: Server) => fetch(`${server.url}/graphql?hold`, { method: 'PATCH' });
export const releaseParts = (server: Server) => fetch(`${server.url}/graphql?release`, { method: 'PATCH' });

/** A response's text as it streams in: `text()` so far, `done` with all of it. */
export function streaming(url: string, init?: RequestInit): { text(): string; done: Promise<string> } {
  let text = '';
  const done = (async () => {
    const response = await fetch(url, init);
    const decoder = new TextDecoder();
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) text += decoder.decode(chunk, { stream: true });
    return text;
  })();
  // A test that failed before it awaited the rest leaves it: the server's stop cuts it.
  done.catch(() => {});
  return { text: () => text, done };
}

/** How long a page takes once its data is in (compiled, warm): ten times it bounds the wait for a first part. */
export async function quietOf(url: string, init?: RequestInit): Promise<number> {
  await (await fetch(url, init)).text();
  const started = Date.now();
  await (await fetch(url, init)).text();
  return Math.max(10 * (Date.now() - started), 2_000);
}

/** The example server fails the todos' comments (a part) until `releaseParts`. */
export const failParts = (server: Server) => fetch(`${server.url}/graphql?fail`, { method: 'PATCH' });

/** A temporary directory of a test's own, short enough for a socket in a directory in it: given to Next.js as TMPDIR. */
export function temporaryDir(): string {
  return mkdtempSync(join(tmpdir(), 'tq-e2e-'));
}

/**
 * What of TactiQL a build left in a temporary directory: withTactiql's directory (tactiql-XXXXXX), this user's (tactiql-<uid>),
 * each with what it holds (a file with its size), so that a failure says what was left.
 */
export function leftoversIn(temporary: string): string[] {
  return readdirSync(temporary)
    .filter((name) => name.startsWith('tactiql-'))
    .map((name) => {
      let inside: string[] = [];
      try {
        inside = readdirSync(join(temporary, name)).map((entry) => {
          const stat = statSync(join(temporary, name, entry), { throwIfNoEntry: false });
          return stat?.isFile() ? `${entry} (${stat.size} bytes)` : stat?.isSocket() ? `${entry} (a socket)` : entry;
        });
      } catch {}
      return `${name}: ${inside.length ? inside.join(', ') : 'empty'}`;
    });
}

/** A wait on a dev server's compile: as long as it keeps writing output (see `untilProgress`). */
export const COMPILING = { quiet: 60_000, cap: 180_000 };
