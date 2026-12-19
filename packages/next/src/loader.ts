/**
 * `@tactiql/next/loader`: the tactiql compiler as a webpack loader, for Turbopack, which runs
 * webpack loaders (`turbopack.rules`) in worker processes of its own. Each process keeps
 * one compiler per project; every compiler sees the whole project, so all of them write
 * the same documents for the server graph and the client graph.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, statSync } from 'node:fs';
import { BuildSession, type NextOptions, type TactiqlConfig } from '@tactiql/compiler';
import { projectFiles, type FileChange } from './project.ts';

/** What `withTactiql` passes the loader: plain data, as Turbopack requires. */
export interface LoaderOptions {
  root: string;
  config?: TactiqlConfig | string;
  verify?: boolean;
  /** The manifest of the build that is running (see `BuildOptions.buildManifest`). */
  buildManifest?: string;
  /** What of the Next.js config decides where its routes are (see `withTactiql`). */
  next?: NextOptions;
  /** False: `next dev` leaves the operations snapshot alone (see `BuildOptions.snapshot`). */
  snapshot?: boolean;
  /**
   * `withTactiql`'s hash of these options and of `@tactiql/next` itself: part of the options, so of
   * the key Turbopack caches a module's output by, which a change of either makes new.
   */
  stamp?: string;
}

/**
 * Where `withTactiql` puts the project's current loader options for the loader (in the environment
 * of the process that loads next.config, which Turbopack's worker processes inherit). The
 * loader takes them over the options it is called with: Turbopack's persistent dev cache runs
 * cached loader tasks again with the options of the config they were cached under (see
 * examples/next/e2e/upstream/turbopack-stale-loader-options), after that config changed.
 */
export function optionsVariable(root: string, distDir = '.next'): string {
  return `TACTIQL_NEXT_LOADER_${createHash('sha256').update(`${root}\0${distDir}`).digest('hex').slice(0, 16).toUpperCase()}`;
}

/**
 * The options to run with: `withTactiql`'s current ones for the project (`current`), else the
 * ones given (the loader used without `withTactiql`).
 */
export function currentOptions(given: LoaderOptions): { options: LoaderOptions; current: boolean } {
  const value = process.env[optionsVariable(given.root, given.next?.distDir)];
  if (value) {
    try {
      return { options: JSON.parse(value) as LoaderOptions, current: true };
    } catch {}
  }
  return { options: given, current: false };
}

/** The part of webpack's loader context the loader uses; Turbopack implements it. */
interface LoaderContext {
  resourcePath: string;
  mode?: string;
  getOptions(): LoaderOptions;
  async(): (error: Error | null, code?: string, map?: string) => void;
  addDependency(file: string): void;
  /** Turbopack watches the directory with everything in it (`dir/**`), in development and in its file system cache. */
  addContextDependency(directory: string): void;
  emitWarning(warning: Error): void;
}

interface Running {
  session: BuildSession;
  /** Modification times of the project's sources, to find what changed since (see `catchUp`). */
  times: Map<string, number | undefined>;
  manifest: string | undefined;
}

/** One session per project and mode in a worker, with the options it was made with. */
const sessions = new Map<string, { options: string; running: Promise<Running> }>();

/** How many sessions this worker holds for a project (one per mode, whatever options it was called with). */
export function sessionCount(root: string): number {
  return [...sessions.keys()].filter((id) => (JSON.parse(id) as unknown[])[0] === root).length;
}

function mtime(file: string): number | undefined {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return undefined;
  }
}

/**
 * The project's session. Called with other options than it was made with, it stays when those
 * are only what a call carries (the first ones win: a worker never runs two sessions of a
 * project side by side, each with its own idea of the project), and is made again with
 * `withTactiql`'s current ones when they changed.
 */
async function runningFor({ options, current }: { options: LoaderOptions; current: boolean }, production: boolean): Promise<Running> {
  const id = JSON.stringify([options.root, options.next?.distDir, production]);
  const key = JSON.stringify(options);
  const known = sessions.get(id);
  if (known && (known.options === key || !current)) return known.running;
  if (known) void known.running.then(({ session }) => session.close(), () => {});
  {
    const running = (async () => {
      const session = new BuildSession({
        ...(options.config !== undefined ? { config: options.config } : {}),
        ...(options.verify !== undefined ? { verify: options.verify } : {}),
        ...(options.buildManifest !== undefined ? { buildManifest: options.buildManifest } : {}),
        ...(options.next !== undefined ? { next: options.next } : {}),
        ...(options.snapshot !== undefined ? { snapshot: options.snapshot } : {}),
      });
      // `serve`: a dev server's builds check arguments and never strip documents.
      await session.start(options.root, { serve: !production, production });
      process.once('exit', () => session.close());
      const times = new Map<string, number | undefined>();
      for (const file of session.compiler!.sourceFiles()) times.set(file, mtime(file));
      for (const file of session.schemaFiles) times.set(file, mtime(file));
      return { session, times, manifest: undefined };
    })();
    sessions.set(id, { options: key, running });
    return running;
  }
}

/**
 * Another process (another worker, the editor) may have changed any module since this one
 * last looked, or created one (a new route reading a definition) or deleted one: a module's
 * document holds what other modules read, so the compiler must see the project as it is now.
 */
function catchUp(running: Running): void {
  const changes: FileChange[] = [];
  for (const [file, before] of running.times) {
    const now = mtime(file);
    if (now === before) continue;
    running.times.set(file, now);
    changes.push({ file, event: now === undefined ? 'delete' : 'update' });
  }
  for (const change of projectFiles(running.session).changes()) {
    if (change.event === 'create') running.times.set(change.file, mtime(change.file));
    else running.times.delete(change.file);
    if (!changes.some((known) => known.file === change.file)) changes.push(change);
  }
  if (changes.length) running.session.changed(changes);
}

/**
 * The persisted manifest of the whole project, written when it changes: each worker
 * compiles a part of the modules, and every one of them writes the same file (see
 * `BuildSession.writeManifest`: `next dev` writes only the one in the build directory).
 */
function writeManifest(running: Running): void {
  const { session } = running;
  if (!session.config.persisted || !session.compiler) return;
  let text: string;
  try {
    text = session.manifest();
  } catch {
    // Two operations share a name: the module that has one reports TACTIQL2001.
    return;
  }
  if (text === running.manifest) return;
  running.manifest = text;
  session.writeManifest();
}

/** A line of `TACTIQL_NEXT_LOADER_TRACE`: a loader call, or a write of the operations snapshot. */
export type Traced = TracedCall | TracedSnapshot;

/** A loader call. */
export interface TracedCall {
  pid: number;
  file: string;
  /** The `snapshot` setting of the options the call carried, and of those it ran with. */
  given: boolean;
  used: boolean;
  /** Whether it ran with `withTactiql`'s current options (see `currentOptions`). */
  current: boolean;
  /**
   * Whether it scheduled a write of the operations snapshot (`TracedSnapshot` follows): `next
   * dev`'s call that compiled a module of the project without errors, the snapshot kept. A call
   * on a file the project does not compile (the generated module, TactiQL's own `dist`) schedules
   * none.
   */
  scheduled: boolean;
  /**
   * The process id of the type checker of the session that ran the call, when it started: how a
   * test counts the checkers a build ran by the ids they had, never by process name.
   */
  checker?: number;
}

/** `next dev`'s write of the operations snapshot once compiles settled: whether it changed the file. */
export interface TracedSnapshot {
  pid: number;
  snapshot: boolean;
}

export const isCall = (line: Traced): line is TracedCall => 'file' in line;

/**
 * Whether each worker that scheduled a write of the snapshot wrote it after its last call that
 * scheduled one (and some worker did): how a test of `next dev` knows its writes settled.
 */
export function wroteAfterScheduling(lines: Traced[]): boolean {
  const pending = new Map<number, boolean>();
  for (const line of lines) {
    if (isCall(line)) {
      if (line.scheduled) pending.set(line.pid, true);
    } else if (pending.has(line.pid)) pending.set(line.pid, false);
  }
  return pending.size > 0 && [...pending.values()].every((open) => !open);
}

/**
 * `TACTIQL_NEXT_LOADER_TRACE`: a file each loader call appends a line to (`TracedCall`) once it
 * ran, which options it carried and which it ran with, and whether it scheduled a write of the
 * snapshot: how a test of `next dev` sees every call of Turbopack's workers, the stale ones
 * included. The snapshot's delayed write adds one (`TracedSnapshot`) when it ran.
 */
function trace(file: string, given: LoaderOptions, { options, current }: { options: LoaderOptions; current: boolean }, scheduled: boolean, checker?: number): void {
  const call: TracedCall = { pid: process.pid, file, given: given.snapshot ?? true, used: options.snapshot ?? true, current, scheduled, ...(checker !== undefined ? { checker } : {}) };
  traceLine(call);
}

function traceLine(line: Traced): void {
  const path = process.env.TACTIQL_NEXT_LOADER_TRACE;
  if (path) appendFileSync(path, `${JSON.stringify(line)}\n`);
}

export default function tactiqlLoader(this: LoaderContext, code: string): void {
  const callback = this.async();
  const given = this.getOptions();
  const resolved = currentOptions(given);
  const production = this.mode === 'production';
  runningFor(resolved, production).then(
    (running) => {
      // Traced once it ran: whether it scheduled a write of the snapshot is what it did, not what
      // its file looks like.
      let scheduled = false;
      try {
        const { session } = running;
        catchUp(running);
        const result = session.transform(this.resourcePath, code);
        if (!result) return callback(null, code);
        if (!running.times.has(this.resourcePath)) running.times.set(this.resourcePath, mtime(this.resourcePath));
        for (const dependency of result.dependencies) this.addDependency(dependency);
        // A module with operations also holds the reads of modules that only start running them
        // (a new reader of a definition), and a module that searched its importers or looked a
        // member up by name can be changed by a module that starts importing, calling or writing
        // it (`watchesEveryFile`): each is compiled again when any module of the project changes,
        // and when one is created in or deleted from the project's directories.
        if (result.operations.length || result.watchesEveryFile) {
          for (const file of running.times.keys()) this.addDependency(file);
          for (const directory of projectFiles(session).roots) this.addContextDependency(directory);
        } else if (result.watchesProject) {
          // A module with a hook outside a 'use client' module: a route created now can render it on the server (TACTIQL1185).
          for (const directory of projectFiles(session).roots) this.addContextDependency(directory);
        }
        // A note once, on the compile that introduces it (see `SessionResult.notes`).
        for (const warning of [...result.warnings, ...result.notes]) this.emitWarning(new Error(session.message(warning, this.resourcePath, code).text));
        if (result.errors.length) {
          return callback(new Error(result.errors.map((error) => session.message(error, this.resourcePath, code).text).join('\n\n')));
        }
        if (result.operations.length) writeManifest(running);
        // `next build`: operations renamed since the committed snapshot, said once, as `tactiql codegen --check` says it.
        const renamed = production && result.operations.length ? session.renameNote() : undefined;
        if (renamed) this.emitWarning(new Error(renamed));
        // `next dev`: the operations snapshot kept current once compiles settle, as webpack's
        // watch mode and the other dev plugins keep it; `next build` writes none.
        if (!production) scheduled = session.scheduleSnapshot(undefined, (wrote) => traceLine({ pid: process.pid, snapshot: wrote }));
        if (result.code === undefined) return callback(null, code);
        callback(null, result.code, result.map ? JSON.stringify(result.map) : undefined);
      } finally {
        trace(this.resourcePath, given, resolved, scheduled, running.session.compiler?.checkerPid);
      }
    },
    (error: Error) => {
      trace(this.resourcePath, given, resolved, false);
      callback(error);
    },
  );
}
