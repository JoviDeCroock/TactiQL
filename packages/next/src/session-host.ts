/**
 * What `@tactiql/next/loader` asks of a compiler, as plain data: a module's file and text in
 * (`CompileRequest`), what to hand Turbopack out (`CompileReply`). The sessions live here, one
 * per project and mode in the process that holds them: the shared compiler process of a build
 * (see `compile-server.ts`), or a loader worker that compiles on its own.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { BuildSession, codes, fileStamp, type NextOptions, type TactiqlConfig } from '@tactiql/compiler';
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
    } catch {
      // Not JSON, so not ours: the options the loader was given.
    }
  }
  return { options: given, current: false };
}

/** A module to compile, and the options of the loader call that asks. */
export interface CompileRequest {
  file: string;
  code: string;
  /** The options the call carried. */
  given: LoaderOptions;
  /** The options it runs with (see `currentOptions`), and whether they are `withTactiql`'s current ones. */
  options: LoaderOptions;
  current: boolean;
  production: boolean;
  /** The version of the project's file list the caller holds (see `CompileReply.files`). */
  filesVersion?: number;
}

/** An error to hand Turbopack: a module's diagnostics, or what was thrown (its stack kept). */
export interface ReplyError {
  kind: 'diagnostics' | 'thrown';
  message: string;
  stack?: string;
}

/** What the loader hands Turbopack for a module, in this order: dependencies, warnings, then the module or its error. */
export interface CompileReply {
  /** The compiled module; undefined, with no `error`: the module as it came. */
  code?: string;
  map?: string;
  dependencies: string[];
  /** Every file of the project is a dependency too (`files`, or the list of `filesVersion` the caller holds). */
  everyFile: boolean;
  /** The project's files, when `everyFile` and the caller does not hold their current version. */
  files?: string[];
  filesVersion?: number;
  /** Directories whose files, created or deleted, are dependencies (`addContextDependency`). */
  contexts: string[];
  /** Warnings and notes, each as the text an `Error` carries to Turbopack. */
  warnings: string[];
  error?: ReplyError;
}

interface Running {
  session: BuildSession;
  /** File stamps of the project's sources, to find what changed since (see `catchUp`). */
  stamps: Map<string, string | undefined>;
  /** Changes when a file joins or leaves `stamps`: the version of the list a reply sends. */
  filesVersion: number;
  manifest: { text: string; files: { file: string; stamp: string | undefined }[] } | undefined;
  /**
   * Closes the session and takes its listener off the process's end, which would keep a replaced session for good.
   * `ending`: the process ends, so a snapshot write still pending is made first (see `BuildSession.flushSnapshot`).
   */
  close(ending?: boolean): void;
}

/** One session per project and mode in this process, with the options it was made with. */
const sessions = new Map<string, { options: string; session: BuildSession; running: Promise<Running> }>();

/** How many sessions this process holds for a project (one per mode, whatever options it was called with). */
export function sessionCount(root: string): number {
  return [...sessions.keys()].filter((id) => (JSON.parse(id) as unknown[])[0] === root).length;
}

/**
 * Closes every session of this process (the shared compiler process as it ends). Nothing asks a
 * closed session of this process for its manifest, so none is built: it would keep a killed
 * build's compiler process and its checker running for seconds. A snapshot write a compile
 * scheduled is made first: `next dev` stopped within its delay must not leave the snapshot stale.
 */
export async function closeSessions(): Promise<void> {
  const all = [...sessions.values()];
  sessions.clear();
  for (const { running } of all) {
    try {
      (await running).close(true);
    } catch {
      // One that failed to start or to close must not keep the others open.
    }
  }
}

/** A config and its imports need not be sources in the TypeScript project. */
function inputStamps(session: BuildSession): Map<string, string | undefined> {
  const compiler = session.compiler!;
  const stamps = new Map<string, string | undefined>();
  for (const file of compiler.sourceFiles()) stamps.set(file, fileStamp(file));
  for (const file of compiler.configFiles()) stamps.set(file, fileStamp(file));
  return stamps;
}

/**
 * The project's session. Called with other options than it was made with, it stays when those
 * are only what a call carries (the first ones win: a process never runs two sessions of a
 * project side by side, each with its own idea of the project), and is made again with
 * `withTactiql`'s current ones when they changed.
 */
async function runningFor({ options, current, production }: CompileRequest, dependencies: string[]): Promise<Running> {
  const id = JSON.stringify([options.root, options.next?.distDir, production]);
  const key = JSON.stringify(options);
  let entry = sessions.get(id);
  if (!entry || (current && entry.options !== key)) {
    if (entry) void entry.running.then((replaced) => replaced.close(), () => {
      // It never started: there is nothing to close.
    });
    const session = new BuildSession({
      ...(options.config !== undefined ? { config: options.config } : {}),
      ...(options.verify !== undefined ? { verify: options.verify } : {}),
      ...(options.buildManifest !== undefined ? { buildManifest: options.buildManifest } : {}),
      ...(options.next !== undefined ? { next: options.next } : {}),
      ...(options.snapshot !== undefined ? { snapshot: options.snapshot } : {}),
    });
    const running = (async () => {
      // `serve`: a dev server's builds check arguments and never strip documents.
      await session.start(options.root, { serve: !production, production });
      const stamps = inputStamps(session);
      // The process ends: a snapshot write still pending is made first (a replaced session's is dropped: newer options win).
      const atExit = () => {
        session.flushSnapshot();
        session.close({ manifest: false });
      };
      process.once('exit', atExit);
      const close = (ending = false) => {
        process.off('exit', atExit);
        if (ending) session.flushSnapshot();
        session.close({ manifest: false });
      };
      return { session, stamps, filesVersion: 0, manifest: undefined, close };
    })();
    entry = { options: key, session, running };
    sessions.set(id, entry);
  }
  try {
    return await entry.running;
  } catch (error) {
    // Every waiting module needs the files that can fix this error. A newer
    // config may have started while this one loaded, so only forget this attempt.
    dependencies.push(...entry.session.startupFiles);
    if (sessions.get(id) === entry) sessions.delete(id);
    entry.session.close({ manifest: false });
    throw error;
  }
}

/**
 * Another process (another worker, the editor) may have changed any module since this one
 * last looked, or created one (a new route reading a definition) or deleted one: a module's
 * document holds what other modules read, so the compiler must see the project as it is now.
 */
function catchUp(running: Running, warnings: string[]): void {
  const changes: FileChange[] = [];
  for (const [file, before] of running.stamps) {
    const now = fileStamp(file);
    if (now === before) continue;
    running.stamps.set(file, now);
    changes.push({ file, event: now === undefined ? 'delete' : 'update' });
  }
  for (const change of projectFiles(running.session).changes()) {
    if (change.event === 'create') running.stamps.set(change.file, fileStamp(change.file));
    else running.stamps.delete(change.file);
    running.filesVersion++;
    if (!changes.some((known) => known.file === change.file)) changes.push(change);
  }
  const { session } = running;
  if (!changes.length && !session.configError) return;
  const previous = session.compiler;
  // The shared compiler writes stderr to its own file. Hand a failed reload
  // to the loader that saw the edit so Next shows the warning once.
  const log = session.log;
  session.log = (message) => {
    if (session.configError) warnings.push(message);
    else log(message);
  };
  try {
    session.changed(changes);
  } finally {
    session.log = log;
  }
  // The last operation can disappear. In that case no module with operations
  // will ask for a write, so the first successful compile has to do it.
  if (session.lastChanged.length || session.compiler !== previous) running.manifest = undefined;
  if (session.compiler !== previous) {
    running.stamps = inputStamps(session);
    running.filesVersion++;
  }
}

/**
 * The persisted manifest of the whole project, written when it changes: every process that
 * compiles writes the same file (see `BuildSession.writeManifest`: `next dev` writes only the one
 * in the build directory).
 */
function writeManifest(running: Running): void {
  const { session } = running;
  if (!session.config.persisted || !session.compiler) return;
  let text: string;
  try {
    text = session.manifest();
  } catch (error) {
    // In dev the module with a duplicate name reports TACTIQL2001. A production
    // build may bundle neither module, but must still ship a complete manifest.
    if (session.mode.serve && error instanceof Error && 'code' in error && error.code === codes.duplicateName) return;
    throw error;
  }
  const known = running.manifest;
  if (known?.text === text && known.files.every(({ file, stamp }) => stamp !== undefined && fileStamp(file) === stamp)) return;
  // The output may have been cleaned or overwritten by another worker. Record
  // only successful writes, so a failed rename never counts as a published file.
  session.writeManifest();
  running.manifest = { text, files: session.manifestOutputs().map((file) => ({ file, stamp: fileStamp(file) })) };
}

/** A line of `TACTIQL_NEXT_LOADER_TRACE`: a loader call, or a write of the operations snapshot. */
export type Traced = TracedCall | TracedSnapshot;

/** A loader call. */
export interface TracedCall {
  /** The process that compiled it: the shared compiler process, or a worker that compiles on its own. */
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
  /**
   * What the call answered, as a hash of its text (the module's code, or its error), when it
   * answered either: how a test compares the modules of two runs without keeping them.
   */
  output?: string;
}

/** `next dev`'s write of the operations snapshot once compiles settled: whether it changed the file. */
export interface TracedSnapshot {
  pid: number;
  snapshot: boolean;
}

export const isCall = (line: Traced): line is TracedCall => 'file' in line;

/**
 * Whether each process that scheduled a write of the snapshot wrote it after its last call that
 * scheduled one (and some process did): how a test of `next dev` knows its writes settled.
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
function trace(request: CompileRequest, scheduled: boolean, checker?: number, reply?: CompileReply): void {
  const answered = reply?.code ?? reply?.error?.message;
  const call: TracedCall = {
    pid: process.pid,
    file: request.file,
    given: request.given.snapshot ?? true,
    used: request.options.snapshot ?? true,
    current: request.current,
    scheduled,
    ...(checker !== undefined ? { checker } : {}),
    ...(answered !== undefined ? { output: createHash('sha256').update(answered).digest('hex').slice(0, 16) } : {}),
  };
  traceLine(call);
}

function traceLine(line: Traced): void {
  const path = process.env.TACTIQL_NEXT_LOADER_TRACE;
  if (path) appendFileSync(path, `${JSON.stringify(line)}\n`);
}

export function thrown(error: unknown): ReplyError {
  return error instanceof Error ? { kind: 'thrown', message: error.message, ...(error.stack !== undefined ? { stack: error.stack } : {}) } : { kind: 'thrown', message: String(error) };
}

/** Whether `file` is the project's: under its root, or a source of its compiler (a module of the workspace its tsconfig includes). */
function ofProject(session: BuildSession, root: string, file: string): boolean {
  let base = resolve(root);
  try {
    base = realpathSync(base);
  } catch {
    // No such directory: compared as it is written.
  }
  const path = relative(base, resolve(file));
  if (path && !path.startsWith('..') && !isAbsolute(path)) return true;
  return session.compiler?.sourceFiles().includes(file) ?? false;
}

/**
 * Compiles a module in this process's session of its project. `projectOnly` (the shared compiler
 * process): a file that is not the project's is handed back as it came, never compiled.
 */
export async function compileModule(request: CompileRequest, { projectOnly = false }: { projectOnly?: boolean } = {}): Promise<CompileReply> {
  const reply: CompileReply = { dependencies: [], everyFile: false, contexts: [], warnings: [] };
  let running: Running;
  try {
    running = await runningFor(request, reply.dependencies);
  } catch (error) {
    trace(request, false);
    reply.error = thrown(error);
    return reply;
  }
  // Traced once it ran: whether it scheduled a write of the snapshot is what it did, not what
  // its file looks like.
  let scheduled = false;
  const { session } = running;
  const { file, code } = request;
  try {
    if (projectOnly && !ofProject(session, request.options.root, file)) return reply;
    catchUp(running, reply.warnings);
    const result = session.transform(file, code);
    if (!result) return reply;
    if (!running.stamps.has(file)) {
      running.stamps.set(file, fileStamp(file));
      running.filesVersion++;
    }
    reply.dependencies = [...result.dependencies];
    if (session.configError) reply.dependencies.push(...session.startupFiles);
    // A module with operations also holds the reads of modules that only start running them
    // (a new reader of a definition), and a module that searched its importers or looked a
    // member up by name can be changed by a module that starts importing, calling or writing
    // it (`watchesEveryFile`): each is compiled again when any module of the project changes,
    // and when one is created in or deleted from the project's directories.
    if (result.operations.length || result.watchesEveryFile) {
      reply.everyFile = true;
      reply.contexts = [...projectFiles(session).roots];
    } else if (result.watchesProject) {
      // A module with a hook outside a 'use client' module: a route created now can render it on the server (TACTIQL1185).
      reply.contexts = [...projectFiles(session).roots];
    }
    // A note once, on the compile that introduces it (see `SessionResult.notes`).
    for (const warning of [...result.warnings, ...result.notes]) reply.warnings.push(session.message(warning, file, code).text);
    if (result.errors.length) {
      reply.error = { kind: 'diagnostics', message: result.errors.map((error) => session.message(error, file, code).text).join('\n\n') };
      return reply;
    }
    if (result.operations.length || !running.manifest) writeManifest(running);
    // `next build`: operations renamed since the committed snapshot, said once, as `tactiql codegen --check` says it.
    const renamed = request.production && result.operations.length ? session.renameNote() : undefined;
    if (renamed) reply.warnings.push(renamed);
    // `next dev`: the operations snapshot kept current once compiles settle, as webpack's
    // watch mode and the other dev plugins keep it; `next build` writes none.
    if (!request.production) scheduled = session.scheduleSnapshot(undefined, (wrote) => traceLine({ pid: process.pid, snapshot: wrote }));
    if (result.code !== undefined) {
      reply.code = result.code;
      if (result.map) reply.map = JSON.stringify(result.map);
    }
    return reply;
  } catch (error) {
    // A schema reload can fail before the transform returns its dependencies.
    // A worker compiling another module still needs the file that can fix it.
    if (!reply.dependencies.length) reply.dependencies.push(...session.startupFiles);
    reply.error = thrown(error);
    return reply;
  } finally {
    if (reply.everyFile) {
      reply.filesVersion = running.filesVersion;
      if (request.filesVersion !== running.filesVersion) reply.files = [...running.stamps.keys()];
    }
    trace(request, scheduled, session.compiler?.checkerPid, reply);
  }
}
