/**
 * A build session, what every plugin compiles through: modules compiled on demand, files that
 * change while it is open, the generated module and the operations snapshot kept up to date.
 */
import { createHash } from 'node:crypto';
import { isPackagePath } from './analysis/builtins.ts';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync, type Dirent, type Stats } from 'node:fs';
import { tmpdir } from 'node:os';
import { sourceText } from './shared/source-text.ts';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { Compiler } from './compiler/compiler.ts';
import { manifestText, type LinkedOperation, type ModuleDependencies, type TransformResult } from './compiler/compiler-types.ts';
import { writeManifestFile } from './project/manifest-file.ts';
import { configInputs, loadConfig, reloadConfig, resolveConfig, type TactiqlConfig, type ResolvedConfig } from './project/config.ts';
import type { NextOptions } from './project/next.ts';
import { formatDiagnostic, type Diagnostic } from './diagnostics/diagnostics.ts';
import { companionPath } from './schema/companions.ts';
import {
  movedName,
  namesakesIn,
  parseSnapshot,
  readSnapshot,
  renderSnapshot,
  retryNameOf,
  snapshotFile,
  snapshotOf,
  SnapshotTracker,
  writeSnapshot as writeSnapshotFile,
} from './reports/snapshot.ts';
import { renamedNote } from './reports/snapshot-diff.ts';
import { runSteps, type Steps } from './shared/steps.ts';
import { ownFrame, within } from './checker/text-reads.ts';

/**
 * What bundler plugins share: `@tactiql/vite-plugin` and `@tactiql/unplugin` (esbuild,
 * Rollup, Rolldown, webpack, Rspack) are thin adapters around a `BuildSession`.
 */

export interface BuildOptions {
  /** Inline config, or the path of a config file. Defaults to `tactiql.config.*` in the root. */
  config?: TactiqlConfig | string;
  /**
   * Compile reads of hoisted arguments with the development check (the transform's
   * `verify`). Defaults to on in the Vite dev server and off in builds; documents and
   * ids are the same either way.
   */
  verify?: boolean;
  /**
   * Where every build of this tool, development builds included, writes the manifest of the
   * build that is running, for a server of that build to read (`@tactiql/next`:
   * `<distDir>/tactiql/persisted-operations.json`). With it, `persisted.manifest` is
   * written by production builds only: a dev server never overwrites what a production
   * build wrote.
   */
  buildManifest?: string;
  /**
   * What of the Next.js config decides where its routes are, from `withTactiql()`: with
   * `serverComponents`, route files are where the server starts running the project's code.
   * Without it, `next.config.*` is read for them.
   */
  next?: NextOptions;
  /**
   * Whether a dev server or a watch build keeps the operations snapshot current (on by
   * default, when the project keeps one). A one-off build writes none either way; `false`
   * leaves the file alone in development too: a test harness whose fixture modules must not
   * reach the committed snapshot.
   */
  snapshot?: boolean;
}

export interface BuildMode {
  /** A dev server (Vite's `serve`) rather than a build. */
  serve: boolean;
  /** A production build: Vite's or webpack's `mode`, else `NODE_ENV`. */
  production: boolean;
  /** Vite's hot updates: modules dispose their live queries when replaced (`TransformOptions.hot`). */
  hot?: boolean;
}

/**
 * Whether compiled modules leave out their document text: `stripDocuments: true` in
 * every build, `'production'` in production builds only, never in a dev server (urql
 * checks documents there, and devtools show them).
 */
export function stripsDocuments(config: ResolvedConfig, mode: BuildMode): boolean {
  const strip = config.persisted?.stripDocuments ?? false;
  if (mode.serve || !strip) return false;
  return strip === true || mode.production;
}

/** A diagnostic as bundlers take an error: the message, where it is, and the code frame. */
export interface BuildMessage {
  /** `TACTIQL1001: Cannot tell where ...` */
  message: string;
  id: string;
  loc: { file: string; line: number; column: number };
  /** The code frame, related locations and help, as `tactiql check` prints them. */
  frame: string;
  /** Everything at once, for bundlers that print only a message (esbuild, webpack). */
  text: string;
}

const SOURCE = /\.[cm]?[jt]sx?$/;

/**
 * `warnings` and `errors` as each compile has them; `notes` only those this compile of the
 * module introduces: a dev server prints a note once, on the save that brings it, not again
 * on every rebuild while it stays (`tactiql check` lists them all).
 *
 * `watchesEveryFile`: a file the module's `dependencies` do not name can change its output. A
 * module that starts importing or calling one whose importers it searched (`depends.importersOf`:
 * the keys its callers pass, the readers of a context), that starts writing a member it looked up
 * by name (`depends.names`), a file of the base name of a module whose name its code holds
 * created or deleted (`namesInCode`), or any module (`depends.anything`). A tool that compiles a module
 * again only when one of its dependencies changes (webpack, Rspack, Next) compiles this one at
 * every change, as it does a module with operations.
 */
type SessionResult = TransformResult & { errors: Diagnostic[]; warnings: Diagnostic[]; notes: Diagnostic[]; watchesEveryFile?: true };
type Change = { file: string; event: 'create' | 'update' | 'delete' };
/**
 * A write of the snapshot `scheduleSnapshot` asked for: its delay and `written`, and once the delay passed its steps,
 * with what they began on (the compiler, what it derived, the changes the session had heard of).
 */
interface PendingSnapshot {
  delay: number;
  written: ((wrote: boolean) => void) | undefined;
  run?: { steps: Steps<boolean>; compiler: Compiler; generation: number; changes: number };
}
/** The modules a change left behind whose output it changed, each with who has it already (`transform`'s `by`). */
type BehindModules = ReadonlyMap<string, ReadonlySet<string>>;

/** What a module was last compiled to, as the build tool got it. */
interface Handed {
  /** The text it was compiled from. */
  code: string;
  /** A digest of the output and its diagnostics (see `digestOf`). */
  output: string;
  /** What that output depends on (see `Compiler.dependencyOf`). */
  depends: ModuleDependencies;
  /** Whether that output may name a place in a file: it has a diagnostic, or `file.tsx:12` in its code. */
  places: boolean;
}

export class BuildSession {
  readonly options: BuildOptions;
  config!: ResolvedConfig;
  compiler: Compiler | undefined;
  mode: BuildMode = { serve: false, production: false };
  private buildFailed = false;
  /** A schema edit can fail before the rest of the same batch reaches the checker. */
  private interrupted: { error: unknown; changes: Change[] } | undefined;
  /** Whether startup, a schema edit or a module failed. A failed build writes no manifest. */
  get failed(): boolean {
    return this.buildFailed || !!this.interrupted;
  }
  set failed(value: boolean) {
    this.buildFailed = value;
  }
  /** Files a watcher can follow even when startup fails before the compiler opens. */
  startupFiles: readonly string[] = [];
  private retryDirectory: string | undefined;
  private retryTimer: ReturnType<typeof setInterval> | undefined;
  /**
   * How the session says what is not a module's diagnostic (a config that does not load
   * while a dev server runs): plugins set their tool's logger.
   */
  log: (message: string) => void = (message) => console.warn(message);
  /** Why the config file did not load at its last change, while the last one that did is used; undefined when it did. */
  configError: string | undefined;
  /** Files read by a failed config edit. The live compiler may know none of them yet. */
  private retryConfig = new Map<string, string | undefined>();
  /** The files the last `changed` (or `rebuild`) found changed, for a tool that says what it checks again. */
  lastChanged: string[] = [];
  /**
   * What each module was last compiled to, as handed out: after a change, the modules
   * whose output is now different are the ones the build tool must transform again.
   */
  private handed = new Map<string, Handed>();
  /** The modules handed out, by each file their output depends on (see `Compiler.dependencyOf`). */
  private dependents = new Map<string, Set<string>>();
  private watchingSharedReads = false;
  /** The operations each compiled module contains, so a module that changes replaces its own. */
  private operations = new Map<string, readonly LinkedOperation[]>();
  /** File stamps of the files the compiler has read, to find changes between builds. */
  private seen = new Map<string, string>();
  /** When the compiler started reading the project (`start`, a restart): a file written before is as it read it. */
  private startedAt = -Infinity;
  /**
   * What each file held when the session last took it into account (the project's files as
   * the compiler read them when it started, then each file `changed` took): a reported change
   * that leaves a file so changes nothing. Not what the checker holds now, which a tool's
   * `transform` can bring up to date before the file's own change is reported.
   */
  private accounted = new Map<string, string>();
  /**
   * The modules a tool compiled from a text the checker did not hold, not reported as changed since, each with what it
   * reached through imports before. A tool can read a save before its watcher reports it (a request comes first): the
   * report then changes nothing in the checker, but the modules handed out are from before the save.
   */
  private ahead = new Map<string, Set<string>>();
  /**
   * Results compiled ahead of the `transform` of the same text that follows (by `cacheKey`
   * when the cache misses, by `affected` for a module whose output changed): a module is
   * compiled once per change. Dropped on any change.
   */
  private prepared = new Map<string, { code: string; result: SessionResult | undefined }>();
  /** The manifest when the compiler closed (see `close`). */
  private closedManifest: { text: string } | { error: unknown } | undefined;
  /** Where packages the project imports would appear (see `Compiler.missingPackages`). */
  private missing: string[] = [];
  /** A pending `writeSnapshot` (see `scheduleSnapshot`). */
  private snapshotTimer: ReturnType<typeof setTimeout> | undefined;
  /** A write `scheduleSnapshot` asked for that is not done: waiting for its delay, or under way in steps (`run`). */
  private snapshotWrite: PendingSnapshot | undefined;
  /** The next step of a write under way (see `scheduleSnapshot`). */
  private snapshotSlice: ReturnType<typeof setImmediate> | undefined;
  /** How many times `changed` ran: a write under way in steps is dropped when it did since the write began. */
  private changes = 0;
  /** Holds on writes in steps (`hold`): none runs a step while one is held. */
  private holds = 0;
  /** How many steps writes of the snapshot in steps have run (a test counts them). */
  snapshotSlices = 0;
  /** The operations snapshot as last written, kept up to date from what changes (see `writeSnapshot`). */
  private snapshotTracker: SnapshotTracker | undefined;
  /** The files changed, and the modules compiled again because of them, since the snapshot was last made. */
  private snapshotChanges = new Set<string>();
  /** The modules those changes reached through imports, before and after (see `Compiler.changes`). */
  private snapshotReached = new Set<string>();
  /**
   * Where a dev server takes the modules a change left behind (see `behind`) once they are compiled again, those whose
   * output changed: it sends them as an update of their own. Unset, `changed` compiles them before it returns.
   */
  followUp: ((modules: BehindModules) => void) | undefined;
  /**
   * The modules handed out whose operations select what every query reads on a type (a shared subscription's or
   * mutation's result) that a change answered without, while that index had modules to analyse (`followUp`): by
   * whether the change made them candidates for another reason too (then they compile, else only if what they selected
   * from the index changed). Compiled again in steps after the change (`behindSteps`); a transform of one takes it off.
   */
  private behind = new Map<string, boolean>();
  /**
   * The modules left behind that a transform took off it, each with who asked for that transform (`by`: an environment of
   * the build tool, each of which holds a result of its own): the others still hold what the change made old.
   */
  private taken = new Map<string, Set<string>>();
  /** The compile of the modules left behind under way, with what it began on (see `PendingSnapshot`). */
  private behindRun: { steps: Steps<BehindModules>; compiler: Compiler; generation: number; changes: number } | undefined;
  /** How many steps compiles of the modules left behind have run (a test counts them). */
  behindSlices = 0;

  /** A watch build (webpack's and Rollup's watch mode, an esbuild context's rebuilds): see `watching`. */
  private watchBuild = false;
  /** Whether `renameNote` compared this build's names with the committed snapshot: once a session. */
  private renamesCompared = false;

  constructor(options: BuildOptions = {}) {
    this.options = options;
  }

  /**
   * Says the build is watched: someone sees each build as they edit, so notes (TACTIQL1342,
   * TACTIQL1349) are made, as for a dev server. A one-off build makes none. Holds from the next
   * compile on, across `start`.
   */
  watching(): void {
    this.watchBuild = true;
  }

  /** Loads the config, generates the schema module and starts the compiler. */
  async start(root: string, mode: BuildMode): Promise<void> {
    clearInterval(this.retryTimer);
    if (this.compiler) this.close({ manifest: false });
    this.startedAt = Date.now();
    this.mode = mode;
    this.failed = true;
    this.interrupted = undefined;
    this.configError = undefined;
    this.retryConfig.clear();
    this.closedManifest = undefined;
    this.handed.clear();
    this.dependents.clear();
    this.operations.clear();
    this.behind.clear();
    this.taken.clear();
    this.behindRun = undefined;
    this.watchingSharedReads = false;
    this.seen.clear();
    this.accounted.clear();
    this.missing = [];
    this.notesOf.clear();
    const { config } = this.options;
    // Bundlers name modules by their real path; the project's files must have the same names.
    const real = realpath(root);
    try {
      this.config = typeof config === 'object' ? resolveConfig(config, real, this.options.next) : await loadConfig(real, config, this.options.next);
    } catch (error) {
      this.startupFiles = typeof config === 'object' ? [] : configInputs(real, config);
      throw error;
    }
    this.startupFiles = [...this.config.schema, this.config.tsconfig, ...this.config.configFiles];
    const compiler = await Compiler.create(this.config);
    try {
      for (const file of [...this.config.schema, ...compiler.tsconfigFiles(), ...compiler.manifestFiles(), ...this.config.configFiles]) this.remember(file);
      this.account(compiler);
      this.missing = compiler.missingPackages();
    } catch (error) {
      compiler.close();
      throw error;
    }
    // A watcher treats the presence of a compiler as a successful start.
    this.compiler = compiler;
    this.failed = false;
  }

  /**
   * A new build of a running session (watch mode): catches up with what changed on disk,
   * files created in or deleted from the project included. Returns the modules whose
   * output changes with it (see `affected`).
   */
  rebuild(): string[] {
    this.failed = false;
    this.lastChanged = [];
    if (!this.compiler) return [];
    const changes: Change[] = [];
    for (const [file, stamp] of this.seen) {
      const now = fileStamp(file);
      if (now === stamp) continue;
      changes.push({ file, event: now === undefined ? 'delete' : 'update' });
    }
    for (const directory of this.missing) if (statOf(directory)) changes.push({ file: directory, event: 'create' });
    return this.changed(changes);
  }

  get schemaFiles(): readonly string[] {
    return this.config.schema;
  }

  /**
   * Rollup and Rolldown can only watch files that exist. Watching the project's
   * directory instead would rebuild on every write to dist. Give the bundler
   * one file outside the project that changes when a missing input appears.
   */
  watchStartupFiles(): readonly string[] {
    clearInterval(this.retryTimer);
    const missing = this.startupFiles.filter((file) => !statOf(file));
    if (!missing.length) return this.startupFiles;
    if (!this.retryDirectory) {
      try {
        this.retryDirectory = mkdtempSync(join(tmpdir(), 'tactiql-watch-'));
        writeFileSync(join(this.retryDirectory, 'retry'), '');
      } catch (error) {
        this.log(`tactiql: could not watch for missing files: ${(error as Error).message}`);
        return this.startupFiles;
      }
    }
    const retry = join(this.retryDirectory, 'retry');
    this.retryTimer = setInterval(() => {
      if (!missing.some((file) => statOf(file))) return;
      clearInterval(this.retryTimer);
      try {
        writeFileSync(retry, String(Date.now()));
      } catch (error) {
        this.log(`tactiql: could not notify the watcher: ${(error as Error).message}`);
      }
    }, 250).unref();
    return [...this.startupFiles.filter((file) => !missing.includes(file)), retry];
  }

  /**
   * Directories where a new module of the project can appear (the tsconfig's `include`),
   * for watchers that otherwise only see the files a build read: a new module can feed a
   * definition or a context that a bundled module holds the query of.
   */
  watchDirectories(includeMissing = false): string[] {
    return this.compiler?.watchDirectories(includeMissing) ?? [];
  }

  /** Files a watcher must track when a module outside its bundle can start reading a
   * definition. Save their timestamps so rebuild() also picks up changes to their text. */
  watchProjectFiles(): string[] {
    const files = this.compiler?.projectFiles() ?? [];
    for (const file of files) if (!this.seen.has(file)) this.remember(file);
    return files;
  }

  /** Where packages the project imports but that are not installed would appear: for watchers to watch. */
  missingPackages(): readonly string[] {
    return this.missing;
  }

  /** Whether a module is one the compiler may rewrite. */
  accepts(id: string): boolean {
    return !!this.compiler && !id.includes('?') && !id.includes('\0') && SOURCE.test(id) && !isPackagePath(id) && id !== this.config.output &&
      id !== companionPath(this.config.output, 'cache') && id !== companionPath(this.config.output, 'testing');
  }

  /**
   * Compiles a module; undefined when it is not one of the project's. `dependencies` are
   * the files its output depends on (see `Compiler.dependencyOf`), and the modules
   * importing those whose importers it searched: the build tool's watch files. `by`: which part
   * of the build tool asks, when several each keep a result (Vite's environments; see `followUp`).
   */
  transform(id: string, code: string, by = ''): SessionResult | undefined {
    if (!this.compiler || !this.accepts(id)) return undefined;
    const waited = this.behind.has(id);
    const last = this.handed.get(id)?.output;
    const result = this.compile(id, code);
    if (!result) return undefined;
    const taken = this.taken.get(id);
    if (taken) taken.add(by);
    else if (waited && digestOf(result) !== last) this.taken.set(id, new Set([by]));
    this.hand(id, code, result);
    if (result.errors.length) this.failed = true;
    return { ...result, notes: this.introduced(id, result.notes) };
  }

  /** The notes of each module's last compile handed out, by place and text (see `SessionResult`). */
  private notesOf = new Map<string, Set<string>>();

  /** The notes a module's compile has that its last one did not. */
  private introduced(id: string, notes: readonly Diagnostic[]): Diagnostic[] {
    // By text, not offset: a line added above it does not make it new.
    const key = (note: Diagnostic) => `${note.code}\0${note.file}\0${note.message}`;
    const before = this.notesOf.get(id);
    this.notesOf.set(id, new Set(notes.map(key)));
    return notes.filter((note) => !before?.has(key(note)));
  }

  /**
   * What a persistent transform cache (Vitest's `fsModuleCache`) must mix into a module's
   * key besides its own text: a module's output also depends on other files (a
   * definition's document holds what its readers read, a component's the fragments of the
   * components it renders, any module the types it imports), so the key is a digest of the
   * output itself. Undefined for a module tactiql leaves as it is, false (do not cache) for
   * one with errors or before the session started. The result is kept for the `transform`
   * that follows.
   */
  cacheKey(id: string, code: string): string | false | undefined {
    if (!this.compiler) return false;
    if (!this.accepts(id)) return undefined;
    const result = this.compile(id, code);
    this.prepared.set(id, { code, result });
    if (!result) return undefined;
    // On a hit the tool runs the cached output, which is this one, without a transform.
    this.hand(id, code, result);
    if (result.errors.length) return false;
    if (result.code === undefined) return undefined;
    const verify = this.options.verify ?? this.mode.serve;
    const strip = stripsDocuments(this.config, this.mode);
    const digest = createHash('sha256').update(result.code).digest('hex');
    return `tactiql:${verify ? 'verify' : ''}:${strip ? 'strip' : ''}:${digest}`;
  }

  /**
   * Brings the compiler up to date with files that changed (watch mode, hot updates);
   * returns the modules whose compiled output changes with them (see `affected`). The
   * project's files are what the tsconfig names now: a file created, renamed or deleted
   * is a change also when no watcher reported it (one that only watches the files a
   * build read).
   */
  changed(reported: readonly Change[]): string[] {
    this.changes++;
    this.lastChanged = [];
    const compiler = this.compiler;
    if (!compiler) return [];
    if (this.interrupted) {
      // The next event may name only the schema, or nothing at all for rebuild().
      const pending = new Map(this.interrupted.changes.map((change) => [change.file, change]));
      for (const change of reported) pending.set(change.file, change);
      reported = [...pending.values()];
    }
    // The edit may have selected a schema that has not been generated yet,
    // or an import outside the project. A watcher can report only a wake-up
    // file, or poll without reporting anything at all.
    const retry = new Set<string>();
    for (const [file, before] of this.retryConfig) {
      const now = fileStamp(file);
      if (before === now) continue;
      retry.add(file);
      if (!reported.some((change) => change.file === file)) {
        reported = [...reported, { file, event: now === undefined ? 'delete' : before === undefined ? 'create' : 'update' }];
      }
    }
    // A generated module deleted while the session runs (a clean of untracked files, a checkout): written
    // back, as a start writes it. The compiler cannot run without it, and a bundler keeps a module that
    // failed for it (Turbopack does, until the module itself changes) after it comes back.
    if (reported.some((change) => change.event === 'delete')) compiler.writeSchemaModule();
    // What differs from what the session took into account, not what was reported: a watcher may report a
    // write from before the compiler started, after it did (macOS's events arrive up to seconds late under
    // load), or a save of the same bytes. A file it never took counts when it is there and was written since
    // the compiler started (a file moved in keeps its time: it is in the project's files when it is a module).
    const changes = reported.filter((change) => retry.has(change.file) || (this.interrupted && this.config.schema.includes(change.file)) || this.ahead.has(change.file) || this.differs(change.file));
    const known = new Set(reported.map((change) => change.file));
    const membership = compiler.membership();
    for (const file of membership.created) if (!known.has(file)) changes.push({ file, event: 'create' });
    for (const file of membership.deleted) if (!known.has(file)) changes.push({ file, event: 'delete' });
    if (!changes.length) return [];
    this.lastChanged = changes.map((change) => change.file);
    this.prepared.clear();
    const config = this.config.configFiles;
    if (config.length && changes.some((change) => config.includes(change.file) || this.retryConfig.has(change.file))) {
      const restarted = this.restart(config[0]!);
      if (restarted) return restarted;
    }
    // A module whose import named a file in other case (TACTIQL1260): the checker may know that
    // file by the import's spelling, which names its fragments, until it starts again.
    if (changes.some((change) => SOURCE.test(change.file) && compiler.miscasedImports(change.file).length)) {
      const restarted = this.restart();
      if (restarted) return restarted;
    }
    // The tsconfig, what it extends and the projects it references: a change of any is one
    // of the project's options or files, which the checker reads from the tsconfig. So is a
    // package.json that decides which files TactiQL's own packages publish (`manifestFiles`).
    const tsconfigs = new Set([...compiler.tsconfigFiles(), ...compiler.manifestFiles()]);
    const options = changes.some((change) => tsconfigs.has(change.file));
    const created: string[] = [];
    const updated: string[] = [];
    const deleted: string[] = [];
    let schema = false;
    for (const { file, event } of changes) {
      if (this.config.schema.includes(file)) schema = true;
      // The checker only looks at files it was told about: a new file is otherwise
      // served uncompiled until the next restart.
      else if (SOURCE.test(file) || tsconfigs.has(file)) (event === 'create' ? created : event === 'delete' ? deleted : updated).push(file);
    }
    if (options && !updated.includes(this.config.tsconfig)) updated.push(this.config.tsconfig);
    // A package that appears: the checker is told of its files, as created.
    const packages = changes.filter((change) => change.event !== 'delete' && this.missing.includes(change.file)).map((change) => change.file);
    for (const directory of packages) created.push(...packageFiles(directory));
    // What the changed modules import, before and after: a module that searched the
    // importers of one of them can find another caller, reader or writer, or lose one.
    const modules = [...updated, ...deleted].filter((file) => SOURCE.test(file));
    const reached = compiler.reachedFrom(modules);
    // Those the checker took from a transform already: what they imported before that.
    const ahead = changes.filter((change) => this.ahead.has(change.file)).map((change) => change.file);
    for (const file of ahead) for (const before of this.ahead.get(file)!) reached.add(before);
    if (schema) {
      try {
        compiler.reloadSchema();
        this.interrupted = undefined;
      } catch (error) {
        this.interrupted = { error, changes };
        throw error;
      }
    }
    for (const { file, event } of changes) {
      this.takeAccount(file);
      if (event === 'delete') {
        this.forget(file);
        this.seen.delete(file);
      } else {
        this.remember(file);
      }
    }
    if (created.length || updated.length || deleted.length) compiler.update({ created, changed: updated, deleted });
    for (const file of compiler.reachedFrom([...updated, ...created].filter((file) => SOURCE.test(file)))) reached.add(file);
    // A file that appears or disappears can change what any import resolves to (the
    // module an import named before it existed, an index file, a declaration file next to
    // a script); a tsconfig what every module is compiled with.
    const everything = created.length > 0 || deleted.length > 0 || options;
    this.missing = compiler.missingPackages();
    // What it extends now.
    if (options) for (const file of [...compiler.tsconfigFiles(), ...compiler.manifestFiles()]) if (!this.seen.has(file)) this.remember(file);
    // A changed import can bring an existing file outside tsconfig.include into
    // the program. Its next edit also has to be visible to rebuild().
    if (this.watchingSharedReads) this.watchProjectFiles();
    // Each change only after the last token of its file (comments or blank lines at its end): no module reads anything
    // that changed, so none but the changed ones compiles to something else (`Compiler.changedOnlyAtEnd`).
    const told = (unchanged: (file: string) => boolean) => !schema && !everything && !packages.length && !ahead.length &&
      changes.every((change) => change.event === 'update' && updated.includes(change.file) && unchanged(change.file));
    const quiet = told((file) => compiler.changedOnlyAtEnd(file));
    // Each change in what no other module reads (comments, the text of the page, a class): only a module whose output
    // names a line can compile to something else.
    const noCode = !quiet && told((file) => compiler.changedNoCode(file));
    const affected = quiet ? [] : this.affected(changes.map((change) => change.file), { reached, everything, noCode });
    for (const file of ahead) this.ahead.delete(file);
    // The snapshot follows the modules: another schema or tsconfig is a new one, and so is a file
    // that appears or goes away (any import may resolve elsewhere: every module may change).
    if (schema || everything) this.snapshotTracker = undefined;
    for (const file of [...changes.map((change) => change.file), ...affected, ...(quiet ? [] : compiler.serverChanges()), ...this.behind.keys()]) this.snapshotChanges.add(file);
    for (const file of reached) this.snapshotReached.add(file);
    // Sent with this change.
    for (const id of affected) this.taken.delete(id);
    this.followBehind();
    return affected;
  }

  /**
   * Starts a compiler again, for the config loaded again from `file` when it is given (which
   * writes the generated schema module): every module handed out is compiled again
   * (returned). A config that does not load, or does not fit the schema, is reported (`log`)
   * and the last one stays: undefined.
   */
  private restart(file?: string): string[] | undefined {
    const previous = this.compiler!;
    const began = Date.now();
    let compiler: Compiler;
    let config: ResolvedConfig | undefined;
    try {
      config = file === undefined ? this.config : reloadConfig(file, { next: this.options.next, previous: this.config });
      compiler = previous.restart(config);
      this.startedAt = began;
    } catch (error) {
      this.configError = (error as Error).message;
      this.log(`${(error as Error).message}\ntactiql: keeping the last config that loaded.`);
      if (file !== undefined) {
        const inputs = config ? [...config.schema, config.tsconfig, ...config.configFiles] : configInputs(this.config.root, file);
        this.retryConfig = new Map(inputs.map((path) => [path, fileStamp(path)]));
        this.startupFiles = [...new Set([...this.config.schema, this.config.tsconfig, ...this.config.configFiles, ...inputs])];
      }
      for (const known of this.config.configFiles) this.remember(known);
      return undefined;
    }
    previous.close();
    this.interrupted = undefined;
    if (file !== undefined) {
      this.configError = undefined;
      this.retryConfig.clear();
      clearInterval(this.retryTimer);
    }
    this.config = config;
    this.compiler = compiler;
    this.startupFiles = [...new Set([...config.schema, config.tsconfig, ...config.configFiles, ...this.retryConfig.keys()])];
    const handed = [...this.handed.keys()];
    this.handed.clear();
    this.dependents.clear();
    this.operations.clear();
    this.behind.clear();
    this.taken.clear();
    this.behindRun = undefined;
    this.watchingSharedReads = false;
    this.seen.clear();
    // Another config is a new snapshot (key fields, mutation results).
    this.snapshotTracker = undefined;
    this.snapshotChanges.clear();
    this.snapshotReached.clear();
    this.notesOf.clear();
    for (const known of [...config.schema, ...compiler.tsconfigFiles(), ...compiler.manifestFiles(), ...config.configFiles]) this.remember(known);
    this.account(compiler);
    this.missing = compiler.missingPackages();
    if (file !== undefined) this.log(`tactiql: ${relative(config.root, file)} changed: compiled again with it.`);
    return handed.sort();
  }

  /**
   * The modules handed out whose compiled output changes with these files (their own
   * text aside, which the build tool sees change): within those whose output depends on
   * them (see `Compiler.dependencyOf`: one that lists one of them, one that searched the
   * importers of a module they `reached` through imports, one named apart from the files
   * of its name when one of those comes or goes, one computed from the whole
   * project, one that read fields the project's queries select which they select no
   * longer or now, one whose part of what the server runs changed; all of them for
   * `everything`), the ones that compile to something else now.
   * A module that changes is compiled once: the result waits for its `transform`.
   *
   * With `noCode`, no code of these files changed (see `Compiler.changedNoCode`): of the modules that depend on them only
   * those whose output names a place in a file are compiled.
   *
   * With a `followUp`, a module whose operations select what every query reads on a type is not compiled while that
   * index has modules to analyse: it is left `behind`, compiled after the change in steps, and sent then if it changed.
   * The index is what makes such a save cost every module an edit can reach, and nothing else the save changes needs it.
   */
  affected(files: readonly string[], options: { reached?: ReadonlySet<string>; everything?: boolean; noCode?: boolean } = {}): string[] {
    const compiler = this.compiler;
    if (!compiler) return [];
    const changed = new Set(files);
    const candidates = new Set<string>();
    for (const file of files) for (const id of this.dependents.get(file) ?? []) candidates.add(id);
    const reached = options.reached ?? compiler.reachedFrom(files.filter((file) => SOURCE.test(file)));
    const writing = new Map<string, boolean>();
    const writers = (names: readonly string[]) => names.some((name) => {
      let known = writing.get(name);
      if (known === undefined) writing.set(name, (known = files.some((file) => SOURCE.test(file) && compiler.writesMember(file, [name]))));
      return known;
    });
    // The base names of the changed sources, once (see `ModuleDependencies.baseNames`).
    const changedNames = new Set(files.filter((file) => SOURCE.test(file)).map((file) => compiler.baseNameKey(file)));
    for (const [id, last] of this.handed) {
      if (options.everything || last.depends.anything || last.depends.importersOf.some((file) => reached.has(file))) candidates.add(id);
      // A module that starts writing a member under a name it looked up across the project.
      else if (last.depends.names.length && writers(last.depends.names)) candidates.add(id);
      // A module named apart from the files of its name, one of which came or went.
      else if (last.depends.baseNames.some((name) => changedNames.has(name))) candidates.add(id);
    }
    // Nothing they read changed: those whose output names a place in a file, which may have moved.
    if (options.noCode) for (const id of candidates) if (this.handed.get(id)?.places === false) candidates.delete(id);
    // A query in an unrelated module can change the fields returned by a mutation
    // or subscription even when there is no import between them.
    const later = !!this.followUp && compiler.sharedFieldsStale;
    const readsShared = (id: string) => (this.operations.get(id) ?? []).some((operation) => compiler.readsFieldIndex(operation));
    for (const [id, operations] of this.operations) {
      if (candidates.has(id)) continue;
      // Asking whether they changed is what analyses every module the change can reach: the run after asks.
      if (later && readsShared(id)) {
        if (!this.behind.has(id)) this.behind.set(id, false);
      } else if (operations.some((operation) => compiler.sharedReadsChanged(operation))) candidates.add(id);
    }
    // Left behind by an earlier change and not compiled since: now, unless they stay behind.
    for (const [id, compile] of this.behind) if (compile) candidates.add(id);
    // What the server runs can reach a module through values, which no import records.
    for (const id of compiler.serverChanges()) if (this.handed.has(id)) candidates.add(id);
    const affected: string[] = [];
    for (const id of candidates) {
      if (changed.has(id)) continue;
      const last = this.handed.get(id);
      // Never handed out: nothing to compare with, the tool compiles it when it needs it.
      // Changed on disk without word of it yet: the tool reads it again.
      if (!last || readText(id) !== last.code) {
        this.behind.delete(id);
        affected.push(id);
        continue;
      }
      if (later && readsShared(id)) {
        this.behind.set(id, true);
        continue;
      }
      this.behind.delete(id);
      const result = this.compile(id, last.code);
      this.prepared.set(id, { code: last.code, result });
      if (digestOf(result) !== last.output) affected.push(id);
      // The same output, from what it depends on now: a module it did not depend on before
      // the change (one a module it reads from imports now) can change it next.
      else if (result) this.hand(id, last.code, result);
    }
    return affected.sort();
  }

  /**
   * The persisted manifest (see `manifestText`): every operation of the project, those of
   * modules this build did not bundle too, so every tool and `tactiql persist` write the
   * same file for the same sources; without the operations only tests start.
   */
  manifest(): string {
    if (this.interrupted) throw this.interrupted.error;
    const compiler = this.compiler;
    if (!compiler && this.closedManifest) {
      if ('error' in this.closedManifest) throw this.closedManifest.error;
      return this.closedManifest.text;
    }
    const operations = [...this.operations.values()].flat();
    if (compiler) for (const file of compiler.schemaModules()) if (!this.operations.has(file)) operations.push(...compiler.operationsOf(file));
    return manifestText(operations, this.config.root);
  }

  /**
   * Where the manifest goes in the build output, relative to it, when the configured
   * path is inside one of these directories (the output directory, or Vite's `public`
   * one, which is copied into it before the manifest exists): undefined otherwise.
   */
  manifestAsset(directories: readonly (string | false | undefined)[]): string | undefined {
    const file = this.config.persisted?.manifest;
    if (!file) return undefined;
    for (const directory of directories) {
      if (!directory) continue;
      const path = relative(directory, file);
      if (path && !path.startsWith('..') && !isAbsolute(path)) return path.split('\\').join('/');
    }
    return undefined;
  }

  /** The build's own manifest, and the configured one unless a dev server has its own. */
  manifestOutputs(): string[] {
    const configured = this.config.persisted?.manifest;
    if (!configured) return [];
    const own = this.options.buildManifest && resolve(this.config.root, this.options.buildManifest);
    if (!own || own === configured) return [configured];
    return this.mode.production && !this.mode.serve ? [own, configured] : [own];
  }

  /** Writes the persisted operations. A file that already holds the manifest is left alone. */
  writeManifest(): void {
    const files = this.manifestOutputs();
    if (!files.length) return;
    const text = this.manifest();
    for (const file of files) writeManifestFile(file, text);
  }

  /**
   * What `tactiql codegen --check` says of operations renamed since the committed snapshot was
   * written (see `renamedNote`), for the build tool to print as a warning: once a session, the
   * first time it is asked once the build has its operations. Only when a name of this build is
   * one of the snapshot's with directories added or taken away (an operation, or a `<Later>`
   * part's retry operation); then the snapshot is made, as `tactiql codegen` would, to say what
   * changed. Undefined without a committed snapshot: nothing to compare.
   */
  renameNote(): string | undefined {
    const compiler = this.compiler;
    if (this.renamesCompared || !compiler || this.failed) return undefined;
    const file = snapshotFile(this.config);
    const current = file && readSnapshot(file);
    if (!file || current === undefined) return undefined;
    this.renamesCompared = true;
    let committed: Set<string>;
    try {
      committed = new Set(parseSnapshot(current).operations.flatMap((operation) => [
        operation.name,
        ...(operation.retries ?? []).flatMap((line) => retryNameOf(line) ?? []),
      ]));
    } catch {
      return undefined;
    }
    const operations = [...this.operations.values()].flat();
    for (const source of compiler.schemaModules()) if (!this.operations.has(source)) operations.push(...compiler.operationsOf(source));
    const names = new Set(operations.filter((operation) => !operation.test).flatMap((operation) => [
      operation.name,
      ...(operation.retries ?? []).flatMap((way) => (way.retry ? [way.retry.name] : [])),
    ]));
    const gone = [...committed].filter((name) => !names.has(name));
    const came = [...names].filter((name) => !committed.has(name));
    if (!gone.some((name) => came.some((other) => movedName(name, other)))) return undefined;
    const checked = compiler.check();
    if (checked.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) return undefined;
    const note = renamedNote({ file, text: renderSnapshot(snapshotOf(compiler, checked.operations)), current }, namesakesIn(compiler));
    return note && `tactiql: ${relative(this.config.root, file)}, the committed operations snapshot, is not what this build sends. ${note} Run "tactiql codegen" and commit it.`;
  }

  /** A diagnostic as a build error or warning; `code` is the text of module `id`, for the frame. */
  message(diagnostic: Diagnostic, id?: string, code?: string): BuildMessage {
    const source = diagnostic.file === id ? code : undefined;
    const text = formatDiagnostic(diagnostic, { cwd: this.config.root, source });
    return {
      message: `${diagnostic.code}: ${diagnostic.message}`,
      id: diagnostic.file,
      loc: { file: diagnostic.file, line: diagnostic.line, column: diagnostic.column - 1 },
      frame: text.split('\n').slice(1).join('\n'),
      text,
    };
  }

  /**
   * Writes the operations snapshot when the project keeps one and it is not current (dev
   * servers and watch builds; a file the same as before is not written, so a watcher sees
   * nothing); nothing is written while the modules it is made of have errors. The first
   * time, and after the schema, the tsconfig or a module with errors, it checks the whole
   * project; after that, only the operations whose modules changed since (see
   * `SnapshotTracker`). Returns whether it wrote.
   */
  writeSnapshot(): boolean {
    this.dropSnapshotWrite();
    return runSteps(this.snapshotSteps());
  }

  /** `writeSnapshot` in steps (see `scheduleSnapshot`). */
  private *snapshotSteps(): Steps<boolean> {
    if (this.interrupted) return false;
    const compiler = this.compiler;
    const file = this.options.snapshot === false ? undefined : snapshotFile(this.config);
    if (!compiler || !file) return false;
    let snapshot;
    if (this.snapshotTracker?.ready) {
      snapshot = yield* this.snapshotTracker.updateSteps(this.snapshotChanges, this.snapshotReached);
    } else {
      const tracker = new SnapshotTracker(compiler);
      snapshot = yield* tracker.resetSteps(yield* compiler.checkSteps());
      this.snapshotTracker = tracker;
    }
    this.snapshotChanges.clear();
    this.snapshotReached.clear();
    if (!snapshot) return false;
    return writeSnapshotFile({ file, text: renderSnapshot(snapshot), current: readSnapshot(file) });
  }

  /**
   * `writeSnapshot` after changes settle: one write for a burst of saves. `written` is told, once
   * the write ran, whether it changed the file (a test's way to wait for it). False when no write
   * was scheduled (no compiler, or no snapshot to keep), and `written` is never told.
   *
   * The write runs in steps, one at a time between the server's other work (`Steps`): a step analyses or links one
   * module, finds one module's reads, or makes one operation's part or section. None runs while a request is held
   * (`hold`), so a request waits for one step at most. A change (`changed`), or anything that drops what the compiler
   * derived, between two steps drops the write, and it starts again `delay` after: the file is written once, whole,
   * by the last step, and is the text `writeSnapshot` writes at once.
   */
  scheduleSnapshot(delay = 300, written?: (wrote: boolean) => void): boolean {
    if (!this.compiler || this.options.snapshot === false || !snapshotFile(this.config)) return false;
    this.dropSnapshotWrite();
    const pending: PendingSnapshot = { delay, written };
    this.snapshotWrite = pending;
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = undefined;
      const compiler = this.compiler;
      if (!compiler) return;
      pending.run = { steps: this.snapshotSteps(), compiler, generation: compiler.generation, changes: this.changes };
      this.nextSlice();
    }, delay);
    this.snapshotTimer.unref?.();
    return true;
  }

  /** Starts compiling the modules a change left behind (see `behind`) again, from the first step. */
  private followBehind(): void {
    this.behindRun = undefined;
    const compiler = this.compiler;
    if (!compiler || !this.followUp || !(this.behind.size || this.taken.size)) return;
    this.behindRun = { steps: this.behindSteps(compiler), compiler, generation: compiler.generation, changes: this.changes };
    this.nextSlice();
  }

  /**
   * The modules left behind, compiled again: first the modules the index of reads by type analyses, one a step, then
   * each module, one a step. Returns those whose output changed, for the build tool to transform again. These stay
   * `behind` until the last step: a change before it drops this run, and the next one has to send them.
   */
  private *behindSteps(compiler: Compiler): Steps<BehindModules> {
    if (this.behind.size) yield* compiler.sharedFieldsSteps();
    // A mutation whose result carries what every query reads links every query of the project: one a step first.
    const carriers = [...this.behind.keys()].some((id) => (this.operations.get(id) ?? []).some((operation) => compiler.readsProjectQueries(operation)));
    if (carriers) yield* compiler.projectQueriesSteps();
    for (const [id, compile] of [...this.behind]) {
      yield;
      // Compiled since (a transform): what the tool holds is current.
      if (!this.behind.has(id)) continue;
      const last = this.handed.get(id);
      let changed = false;
      if (last && readText(id) !== last.code) changed = true;
      else if (last && (compile || (this.operations.get(id) ?? []).some((operation) => compiler.sharedReadsChanged(operation)))) {
        const result = this.compile(id, last.code);
        this.prepared.set(id, { code: last.code, result });
        changed = digestOf(result) !== last.output;
        if (!changed && result) this.hand(id, last.code, result);
      }
      if (changed) this.behind.set(id, true);
      else this.behind.delete(id);
    }
    return this.sendBehind();
  }

  /** The modules left behind to send now, each with who holds its new output already. */
  private sendBehind(): BehindModules {
    const modules = new Map<string, ReadonlySet<string>>(this.taken);
    for (const id of this.behind.keys()) modules.set(id, new Set());
    this.behind.clear();
    this.taken.clear();
    return modules;
  }

  /** The next step of the compile of the modules left behind, then of the snapshot write, once nothing holds them. */
  private nextSlice(): void {
    if (this.holds || this.snapshotSlice || !(this.behindRun || this.snapshotWrite?.run)) return;
    this.snapshotSlice = setImmediate(() => {
      this.snapshotSlice = undefined;
      this.slice();
    });
    // Not unref'd: an unref'd immediate does not wake the event loop, and would run only when something else does.
  }

  private slice(): void {
    if (this.behindRun) return this.behindSlice();
    const pending = this.snapshotWrite;
    const run = pending?.run;
    if (!pending || !run || this.holds) return;
    // What it began on changed: begun again once changes settle.
    if (run.compiler !== this.compiler || run.generation !== run.compiler.generation || run.changes !== this.changes) {
      this.scheduleSnapshot(pending.delay, pending.written);
      return;
    }
    this.snapshotSlices++;
    let step: IteratorResult<void, boolean>;
    try {
      step = run.steps.next();
    } catch (error) {
      this.snapshotWrite = undefined;
      console.error(`tactiql: the operations snapshot was not written: ${(error as Error).message}`);
      pending.written?.(false);
      return;
    }
    // What a step drops itself, the write at once would have dropped too: only what others do between steps counts.
    run.generation = run.compiler.generation;
    if (!step.done) return this.nextSlice();
    this.snapshotWrite = undefined;
    pending.written?.(step.value);
  }

  private behindSlice(): void {
    const run = this.behindRun;
    if (!run || this.holds) return;
    // What it began on changed: the change that did began it again (`changed`); something else, here.
    if (run.compiler !== this.compiler || run.generation !== run.compiler.generation || run.changes !== this.changes) return this.followBehind();
    this.behindSlices++;
    let step: IteratorResult<void, BehindModules>;
    try {
      step = run.steps.next();
    } catch (error) {
      // The tool compiles each again itself, and shows what failed: none stays as it was.
      console.error(`tactiql: could not compile again after a change: ${(error as Error).message}`);
      step = { done: true, value: this.sendBehind() };
    }
    run.generation = run.compiler.generation;
    if (step.done) {
      this.behindRun = undefined;
      if (step.value.size) this.followUp?.(step.value);
    }
    this.nextSlice();
  }

  /** Whether modules a change left behind (see `behind`) wait to be compiled again. */
  get behindPending(): boolean {
    return this.behind.size > 0 || this.taken.size > 0;
  }

  /** The modules a change left behind (see `behind`): what a build tool holds of them may be stale until they are sent. */
  behindModules(): string[] {
    return [...this.behind.keys()];
  }

  /**
   * Holds writes of the snapshot in steps back until the returned function is called (a dev server's request, from
   * when it comes until it is answered): the step under way ends, and none runs after it while any hold is.
   */
  hold(): () => void {
    this.holds++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.holds--;
      this.nextSlice();
    };
  }

  /** Whether a write of the snapshot is scheduled or under way. */
  get snapshotPending(): boolean {
    return !!this.snapshotWrite;
  }

  private dropSnapshotWrite(): void {
    clearTimeout(this.snapshotTimer);
    this.snapshotTimer = undefined;
    clearImmediate(this.snapshotSlice);
    this.snapshotSlice = undefined;
    this.snapshotWrite = undefined;
    // The step it cleared may have been the compile's of the modules left behind.
    this.nextSlice();
  }

  /**
   * Runs a pending `scheduleSnapshot` write now, whole, before its delay (or the steps left of it): a process that
   * ends (a dev server stopped right after a compile) writes what that compile changed instead of dropping it.
   */
  flushSnapshot(): void {
    const pending = this.snapshotWrite;
    if (!pending) return;
    let wrote = false;
    try {
      wrote = this.writeSnapshot();
    } catch (error) {
      console.error(`tactiql: the operations snapshot was not written: ${(error as Error).message}`);
    }
    pending.written?.(wrote);
  }

  /** Drops a pending `scheduleSnapshot` write: a run that turns out not to keep the snapshot (Vitest's). */
  cancelSnapshot(): void {
    this.dropSnapshotWrite();
  }

  /**
   * Ends the session and its checker. `manifest: false` when nothing asks for the manifest after
   * it (a process that ends): building it asks the checker for every operation of the project,
   * seconds on a large one that the build compiled only part of.
   */
  close({ manifest = true }: { manifest?: boolean } = {}): void {
    clearInterval(this.retryTimer);
    if (this.retryDirectory) {
      try {
        rmSync(this.retryDirectory, { recursive: true, force: true });
      } catch (error) {
        this.log(`tactiql: could not remove ${this.retryDirectory}: ${(error as Error).message}`);
      }
      this.retryDirectory = undefined;
    }
    this.behindRun = undefined;
    this.behind.clear();
    this.taken.clear();
    this.dropSnapshotWrite();
    this.prepared.clear();
    // The operations of modules the build did not bundle are the checker's to tell: a
    // manifest asked for after the build ended (Rollup's generateBundle) has them still.
    if (manifest && this.compiler && this.config?.persisted && !this.failed) {
      try {
        this.closedManifest = { text: this.manifest() };
      } catch (error) {
        // After closing, only bundled modules remain in this.operations. A
        // second attempt from just those modules could hide a conflict.
        this.closedManifest = { error };
      }
    }
    this.compiler?.close();
    this.compiler = undefined;
    // The tracker holds the compiler it was made with: a host that keeps a closed session (a
    // listener for the process's end) would keep the compiler, and its whole snapshot, with it.
    this.snapshotTracker = undefined;
    this.snapshotChanges.clear();
    this.snapshotReached.clear();
  }

  /** Compiles a module without handing it out. */
  private compile(id: string, code: string): SessionResult | undefined {
    if (this.interrupted) throw this.interrupted.error;
    const prepared = this.prepared.get(id);
    if (prepared) {
      this.prepared.delete(id);
      if (prepared.code === code) return prepared.result;
    }
    // The session's own question, owed by no frame.
    const before = within(ownFrame(), () => {
      const held = this.compiler!.sourceTextOf(id);
      return held !== undefined && held !== sourceText(code) ? this.compiler!.reachedFrom([id]) : undefined;
    });
    const result = this.compiler!.transform(id, code, {
      verify: this.options.verify ?? this.mode.serve,
      stripDocuments: stripsDocuments(this.config, this.mode),
      hot: this.mode.hot,
    });
    // Another text than the checker held: the change that reports it finds it there (see `ahead`).
    if (before && !this.compiler!.changedOnlyAtEnd(id)) {
      const known = this.ahead.get(id);
      if (known) for (const file of before) known.add(file);
      else this.ahead.set(id, before);
    }
    if (!result) return undefined;
    this.remember(id);
    // The files whose change can change it, for `rebuild` to look at: those it lists, the
    // modules importing those whose importers it searched, every one for a module computed
    // from the whole project (one whose operations read the shared fields of a type: see
    // `hand`). A file first seen now: one whose time is known is brought up to date by `changed`.
    const compiler = this.compiler!;
    const importers = result.depends.importersOf.length ? compiler.importersOf(result.depends.importersOf).filter((file) => file !== id) : [];
    const watched = result.depends.anything ? compiler.projectFiles() : [...result.dependencies, ...importers];
    for (const file of watched) if (!this.seen.has(file)) this.remember(file);
    return {
      ...result,
      // A bundler that compiles a module again only when one of its files changes (webpack,
      // Rspack) is given the modules importing those whose importers it searched too: one
      // of them becoming a server module, say, changes it (TACTIQL1185).
      dependencies: importers.length ? [...new Set([...result.dependencies, ...importers])].sort() : result.dependencies,
      ...(result.depends.anything || result.depends.importersOf.length || result.depends.names.length || result.namesInCode.length
        ? { watchesEveryFile: true as const }
        : {}),
      errors: result.diagnostics.filter((diagnostic) => diagnostic.severity === 'error'),
      warnings: result.diagnostics.filter((diagnostic) => diagnostic.severity === 'warning'),
      // Made for a dev server or a watched build only: a one-off build prints no notes. A cache
      // life's note is a dev server's alone.
      notes:
        this.mode.serve || this.watchBuild
          ? [...this.compiler!.notes(result.operations), ...(this.mode.serve ? this.compiler!.cacheLifeNotes(id) : [])]
          : [],
    };
  }

  /** Records what the build tool got for a module: what a later change is compared with. */
  private hand(id: string, code: string, result: SessionResult): void {
    this.forget(id);
    this.handed.set(id, { code, output: digestOf(result), depends: result.depends, places: result.diagnostics.length > 0 || /\.[cm]?[jt]sx?:\d/.test(result.code ?? '') });
    for (const dependency of result.depends.files) {
      let modules = this.dependents.get(dependency);
      if (!modules) this.dependents.set(dependency, (modules = new Set()));
      modules.add(id);
    }
    this.operations.set(id, result.operations);
    if (!this.watchingSharedReads && result.operations.some((operation) => this.compiler!.readsSharedFields(operation))) {
      // rebuild() receives no watcher event. A reader outside the loaded bundle can
      // still change this document; remember its timestamp before the first edit.
      this.watchProjectFiles();
      this.watchingSharedReads = true;
    }
  }

  private forget(id: string): void {
    const last = this.handed.get(id);
    this.behind.delete(id);
    if (!last) return;
    for (const dependency of last.depends.files) this.dependents.get(dependency)?.delete(id);
    this.handed.delete(id);
    this.operations.delete(id);
  }

  private remember(file: string): void {
    const stamp = fileStamp(file);
    if (stamp !== undefined) this.seen.set(file, stamp);
  }

  /** Takes the project's files as the compiler read them, and the files it reads besides, into account (see `accounted`). */
  private account(compiler: Compiler): void {
    // Under a frame of its own, which owes every file of the project: a digest of each, kept only to
    // tell later which files changed (`accounted`), which nothing the compiler keeps is made of.
    // What it reads (every file of the project, digested to tell later which ones changed) is owed by no frame.
    within(ownFrame(), () => this.accountAll(compiler));
  }

  private accountAll(compiler: Compiler): void {
    this.accounted.clear();
    this.ahead.clear();
    for (const file of compiler.projectFiles()) {
      const text = compiler.sourceTextOf(file);
      if (text !== undefined) this.accounted.set(file, digestText(text));
    }
    for (const file of this.seen.keys()) if (!this.accounted.has(file)) this.takeAccount(file);
  }

  /** Takes a file as it is now into account (see `accounted`); a file gone is forgotten. */
  private takeAccount(file: string): void {
    // As `accountAll` digests it: the text the checker holds, without a byte order mark.
    const text = plainText(file);
    if (text === undefined) this.accounted.delete(file);
    else this.accounted.set(file, digestText(text));
  }

  /**
   * Whether a file a watcher reported differs from what the session took into account (see
   * `accounted`), or from what the checker holds of it (a tool's `transform` of text the file no
   * longer has). A directory, and where a missing package would appear, always do: what is in
   * them is the project's files and packages, which `changed` looks at.
   */
  private differs(file: string): boolean {
    const stat = statOf(file);
    if (this.missing.includes(file) || stat?.isDirectory()) return true;
    const text = plainText(file);
    const held = this.compiler!.sourceTextOf(file);
    if (held !== undefined && held !== text) return true;
    const before = this.accounted.get(file);
    if (before === undefined) return text !== undefined && !((stat?.mtimeMs ?? Infinity) < this.startedAt);
    if (text === undefined || digestText(text) !== before) return true;
    // Saving identical bytes should cost one read, even across many polls.
    // Use the stamp from before the read so an intervening edit is seen too.
    if (stat && this.seen.has(file)) this.seen.set(file, fileStamp(stat)!);
    return false;
  }
}

function digestText(text: string): string {
  return createHash('sha256').update(text).digest('base64');
}

function statOf(file: string): Stats | undefined {
  try {
    return statSync(file);
  } catch {
    return undefined;
  }
}

/**
 * What a build tool shows and keeps of a module's result: its code, and each diagnostic whole
 * (a warning is shown where the module is transformed). A diagnostic's related locations name
 * lines of other files, and its fix edits them: an edit there that moves them changes what the
 * tool shows though the module's code stays the same. Whether it watches the project or every
 * file is the tool's to act on (`watchesProject`, `watchesEveryFile`).
 */
function digestOf(result: SessionResult | undefined): string {
  if (!result) return '';
  const hash = createHash('sha256').update(result.code ?? '\0');
  for (const diagnostic of result.diagnostics) hash.update(`\0${JSON.stringify(diagnostic)}`);
  if (result.watchesProject) hash.update('\0watches the project');
  if (result.watchesEveryFile) hash.update('\0watches every file');
  return hash.digest('hex');
}

/** A package's manifest and declaration and script files, for the checker to hear of. */
function packageFiles(directory: string, depth = 0): string[] {
  const out: string[] = [];
  let entries: Dirent[];
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory() && entry.name !== 'node_modules' && depth < 3) out.push(...packageFiles(path, depth + 1));
    else if (entry.name === 'package.json' || SOURCE.test(entry.name)) out.push(path);
  }
  return out;
}

function readText(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

/** A file's text as the checker holds it, without a byte order mark (see source-text.ts). */
function plainText(file: string): string | undefined {
  const text = readText(file);
  return text === undefined ? undefined : sourceText(text);
}

function realpath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * Which files a watcher should read again. Restoring a tree can keep the
 * modification times and sizes, even when a reader selects a different field.
 * A replacement changes the inode, an in-place edit the change time.
 */
export function fileStamp(file: string | Stats): string | undefined {
  const stat = typeof file === 'string' ? statOf(file) : file;
  return stat && `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}
