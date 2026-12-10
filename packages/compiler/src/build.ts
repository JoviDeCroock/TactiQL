import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative } from 'node:path';
import { Compiler, type LinkedOperation, type TransformResult } from './compiler.ts';
import { loadConfig, resolveConfig, type NogqlConfig, type ResolvedConfig } from './config.ts';
import type { NextOptions } from './next.ts';
import { formatDiagnostic, type Diagnostic } from './diagnostics.ts';
import { companionPath } from './companions.ts';
import { readSnapshot, renderSnapshot, snapshotFile, SnapshotTracker, writeSnapshot as writeSnapshotFile } from './snapshot.ts';

/**
 * What bundler plugins share: `@nogql/vite-plugin` and `@nogql/unplugin` (esbuild,
 * Rollup, Rolldown, webpack, Rspack) are thin adapters around a `BuildSession`.
 */

export interface BuildOptions {
  /** Inline config, or the path of a config file. Defaults to `nogql.config.*` in the root. */
  config?: NogqlConfig | string;
  /**
   * Compile reads of hoisted arguments with the development check (the transform's
   * `verify`). Defaults to on in the Vite dev server and off in builds; documents and
   * ids are the same either way.
   */
  verify?: boolean;
  /**
   * What of the Next.js config decides where its routes are, from `withNogql()`: with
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
  /** `NOGQL1001: Cannot tell where ...` */
  message: string;
  id: string;
  loc: { file: string; line: number; column: number };
  /** The code frame, related locations and help, as `nogql check` prints them. */
  frame: string;
  /** Everything at once, for bundlers that print only a message (esbuild, webpack). */
  text: string;
}

const SOURCE = /\.[cm]?[jt]sx?$/;

/**
 * `warnings` and `errors` as each compile has them; `notes` only those this compile of the
 * module introduces: a dev server prints a note once, on the save that brings it, not again
 * on every rebuild while it stays (`nogql check` lists them all).
 */
type SessionResult = TransformResult & { errors: Diagnostic[]; warnings: Diagnostic[]; notes: Diagnostic[] };

/** What a module was last compiled to, as the build tool got it. */
interface Handed {
  /** The text it was compiled from. */
  code: string;
  /** A digest of the output and its diagnostics (see `digestOf`). */
  output: string;
  dependencies: readonly string[];
}

export class BuildSession {
  readonly options: BuildOptions;
  config!: ResolvedConfig;
  compiler: Compiler | undefined;
  mode: BuildMode = { serve: false, production: false };
  /** Whether a module reported an error since the build started: no manifest then. */
  failed = false;
  /**
   * What each module was last compiled to, as handed out: after a change, the modules
   * whose output is now different are the ones the build tool must transform again.
   */
  private handed = new Map<string, Handed>();
  /** The modules handed out, by each file their output depends on (see `Compiler.dependenciesOf`). */
  private dependents = new Map<string, Set<string>>();
  private watchingSharedReads = false;
  /** The operations each compiled module contains, so a module that changes replaces its own. */
  private operations = new Map<string, readonly LinkedOperation[]>();
  /** Modification times of the files the compiler has read, to find changes between builds. */
  private seen = new Map<string, number>();
  /**
   * Results compiled ahead of the `transform` of the same text that follows (by `cacheKey`
   * when the cache misses, by `affected` for a module whose output changed): a module is
   * compiled once per change. Dropped on any change.
   */
  private prepared = new Map<string, { code: string; result: SessionResult | undefined }>();
  /** A pending `writeSnapshot` (see `scheduleSnapshot`). */
  private snapshotTimer: ReturnType<typeof setTimeout> | undefined;
  /** The operations snapshot as last written, kept up to date from what changes (see `writeSnapshot`). */
  private snapshotTracker: SnapshotTracker | undefined;
  /** The files changed, and the modules compiled again because of them, since the snapshot was last made. */
  private snapshotChanges = new Set<string>();

  /** A watch build (webpack's and Rollup's watch mode, an esbuild context's rebuilds): see `watching`. */
  private watchBuild = false;

  constructor(options: BuildOptions = {}) {
    this.options = options;
  }

  /**
   * Says the build is watched: someone sees each build as they edit, so notes (NOGQL1342,
   * NOGQL1349) are made, as for a dev server. A one-off build makes none. Holds from the next
   * compile on, across `start`.
   */
  watching(): void {
    this.watchBuild = true;
  }

  /** Loads the config, generates the schema module and starts the compiler. */
  async start(root: string, mode: BuildMode): Promise<void> {
    this.mode = mode;
    this.failed = false;
    const { config } = this.options;
    // Bundlers name modules by their real path; the project's files must have the same names.
    const real = realpath(root);
    this.config = typeof config === 'object' ? resolveConfig(config, real, this.options.next) : await loadConfig(real, config, this.options.next);
    this.compiler?.close();
    this.compiler = await Compiler.create(this.config);
    this.handed.clear();
    this.dependents.clear();
    this.operations.clear();
    this.watchingSharedReads = false;
    this.seen.clear();
    this.prepared.clear();
    this.snapshotTracker = undefined;
    this.snapshotChanges.clear();
    this.notesOf.clear();
    for (const file of [...this.config.schema, this.config.tsconfig]) this.remember(file);
  }

  /**
   * A new build of a running session (watch mode): catches up with what changed on disk,
   * files created in or deleted from the project included. Returns the modules whose
   * output changes with it (see `affected`).
   */
  rebuild(): string[] {
    this.failed = false;
    if (!this.compiler) return [];
    const changes: { file: string; event: 'update' | 'delete' }[] = [];
    for (const [file, time] of this.seen) {
      const now = mtime(file);
      if (now === time) continue;
      changes.push({ file, event: now === undefined ? 'delete' : 'update' });
    }
    return this.changed(changes);
  }

  get schemaFiles(): readonly string[] {
    return this.config.schema;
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

  /** Whether a module is one the compiler may rewrite. */
  accepts(id: string): boolean {
    return !!this.compiler && !id.includes('?') && !id.includes('\0') && SOURCE.test(id) && !id.includes('/node_modules/') && id !== this.config.output &&
      id !== companionPath(this.config.output, 'cache') && id !== companionPath(this.config.output, 'testing');
  }

  /**
   * Compiles a module; undefined when it is not one of the project's. `dependencies` are
   * the files its output depends on (see `Compiler.dependenciesOf`): the build tool's
   * watch files.
   */
  transform(id: string, code: string): SessionResult | undefined {
    if (!this.compiler || !this.accepts(id)) return undefined;
    const result = this.compile(id, code);
    if (!result) return undefined;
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
   * output itself. Undefined for a module nogql leaves as it is, false (do not cache) for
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
    return `nogql:${verify ? 'verify' : ''}:${strip ? 'strip' : ''}:${digest}`;
  }

  /**
   * Brings the compiler up to date with files that changed (watch mode, hot updates);
   * returns the modules whose compiled output changes with them (see `affected`). The
   * project's files are what the tsconfig names now: a file created, renamed or deleted
   * is a change also when no watcher reported it (one that only watches the files a
   * build read).
   */
  changed(reported: readonly { file: string; event: 'create' | 'update' | 'delete' }[]): string[] {
    const compiler = this.compiler;
    if (!compiler) return [];
    const changes = [...reported];
    const known = new Set(reported.map((change) => change.file));
    const membership = compiler.membership();
    for (const file of membership.created) if (!known.has(file)) changes.push({ file, event: 'create' });
    for (const file of membership.deleted) if (!known.has(file)) changes.push({ file, event: 'delete' });
    if (!changes.length) return [];
    this.prepared.clear();
    const created: string[] = [];
    const updated: string[] = [];
    const deleted: string[] = [];
    let schema = false;
    for (const { file, event } of changes) {
      if (event === 'delete') {
        this.forget(file);
        this.seen.delete(file);
      } else {
        this.remember(file);
      }
      if (this.config.schema.includes(file)) schema = true;
      // The checker only looks at files it was told about: a new file is otherwise
      // served uncompiled until the next restart.
      else if (SOURCE.test(file) || file === this.config.tsconfig) (event === 'create' ? created : event === 'delete' ? deleted : updated).push(file);
    }
    if (schema) compiler.reloadSchema();
    if (created.length || updated.length || deleted.length) compiler.update({ created, changed: updated, deleted });
    // A changed import can bring an existing file outside tsconfig.include into
    // the program. Its next edit also has to be visible to rebuild().
    if (this.watchingSharedReads) this.watchProjectFiles();
    const affected = this.affected(changes.map((change) => change.file));
    // The snapshot follows the modules: another schema or tsconfig is a new one.
    if (schema || changes.some((change) => change.file === this.config.tsconfig)) this.snapshotTracker = undefined;
    for (const file of [...changes.map((change) => change.file), ...affected]) this.snapshotChanges.add(file);
    return affected;
  }

  /**
   * The modules handed out whose compiled output changes with these files (their own
   * text aside, which the build tool sees change): within those that list one of them
   * as a dependency, and those whose operations a module importing one of them can start
   * feeding (see `Compiler.affectedBy`), the ones that compile to something else now.
   * A module that changes is compiled once: the result waits for its `transform`.
   */
  affected(files: readonly string[]): string[] {
    const compiler = this.compiler;
    if (!compiler) return [];
    const changed = new Set(files);
    const candidates = new Set<string>();
    for (const file of files) for (const id of this.dependents.get(file) ?? []) candidates.add(id);
    for (const id of compiler.affectedBy(files)) candidates.add(id);
    // A query in an unrelated module can change the fields returned by a mutation
    // or subscription even when there is no import between them.
    for (const [id, operations] of this.operations) {
      if (!candidates.has(id) && operations.some((operation) => compiler.sharedReadsChanged(operation))) candidates.add(id);
    }
    const affected: string[] = [];
    for (const id of candidates) {
      if (changed.has(id)) continue;
      const last = this.handed.get(id);
      // Never handed out: nothing to compare with, the tool compiles it when it needs it.
      // Changed on disk without word of it yet: the tool reads it again.
      if (!last || readText(id) !== last.code) {
        affected.push(id);
        continue;
      }
      const result = this.compile(id, last.code);
      this.prepared.set(id, { code: last.code, result });
      if (digestOf(result) !== last.output) affected.push(id);
    }
    return affected.sort();
  }

  /**
   * The persisted manifest (`{ id: document }`) of what was compiled, without the operations
   * only tests start. Throws when two operations share a name: servers and tooling tell
   * operations apart by name.
   */
  manifest(): string {
    const manifest: Record<string, string> = {};
    const named = new Map<string, LinkedOperation>();
    const all = [...this.operations.values()].flat().sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1));
    for (const operation of all) {
      if (operation.test) continue;
      const other = named.get(operation.name);
      if (other && other.id !== operation.id) {
        throw new Error(`nogql: two operations are named "${operation.name}" (${other.file} and ${operation.file}). Rename one of the functions or modules.`);
      }
      named.set(operation.name, operation);
      manifest[operation.id] = operation.persistedDocument;
    }
    return JSON.stringify(manifest, null, 2) + '\n';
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

  /** Writes the manifest to the configured path, when persisted operations are on. */
  writeManifest(): void {
    const file = this.config.persisted?.manifest;
    if (!file) return;
    const text = this.manifest();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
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
    clearTimeout(this.snapshotTimer);
    this.snapshotTimer = undefined;
    const compiler = this.compiler;
    const file = this.options.snapshot === false ? undefined : snapshotFile(this.config);
    if (!compiler || !file) return false;
    let snapshot;
    if (this.snapshotTracker?.ready) {
      snapshot = this.snapshotTracker.update(this.snapshotChanges);
    } else {
      this.snapshotTracker = new SnapshotTracker(compiler);
      snapshot = this.snapshotTracker.reset(compiler.check());
    }
    this.snapshotChanges.clear();
    if (!snapshot) return false;
    return writeSnapshotFile({ file, text: renderSnapshot(snapshot), current: readSnapshot(file) });
  }

  /** `writeSnapshot` after changes settle: one write for a burst of saves. */
  scheduleSnapshot(delay = 300): void {
    if (!this.compiler || this.options.snapshot === false || !snapshotFile(this.config)) return;
    clearTimeout(this.snapshotTimer);
    this.snapshotTimer = setTimeout(() => {
      try {
        this.writeSnapshot();
      } catch (error) {
        console.error(`nogql: the operations snapshot was not written: ${(error as Error).message}`);
      }
    }, delay);
    this.snapshotTimer.unref?.();
  }

  close(): void {
    clearTimeout(this.snapshotTimer);
    this.snapshotTimer = undefined;
    this.prepared.clear();
    this.compiler?.close();
    this.compiler = undefined;
  }

  /** Compiles a module without handing it out. */
  private compile(id: string, code: string): SessionResult | undefined {
    const prepared = this.prepared.get(id);
    if (prepared) {
      this.prepared.delete(id);
      if (prepared.code === code) return prepared.result;
    }
    const result = this.compiler!.transform(id, code, {
      verify: this.options.verify ?? this.mode.serve,
      stripDocuments: stripsDocuments(this.config, this.mode),
      hot: this.mode.hot,
    });
    if (!result) return undefined;
    this.remember(id);
    // A file first seen now: one whose time is known is brought up to date by `changed`.
    for (const dependency of result.dependencies) if (!this.seen.has(dependency)) this.remember(dependency);
    return {
      ...result,
      errors: result.diagnostics.filter((diagnostic) => diagnostic.severity === 'error'),
      warnings: result.diagnostics.filter((diagnostic) => diagnostic.severity === 'warning'),
      // Made for a dev server or a watched build only: a one-off build prints no notes. The
      // cacheLife notes are a dev server's (NOGQL1271).
      notes: this.mode.serve ? [...this.compiler!.notes(result.operations), ...this.compiler!.cacheLifeNotes(id)] : this.watchBuild ? this.compiler!.notes(result.operations) : [],
    };
  }

  /** Records what the build tool got for a module: what a later change is compared with. */
  private hand(id: string, code: string, result: SessionResult): void {
    this.forget(id);
    this.handed.set(id, { code, output: digestOf(result), dependencies: result.dependencies });
    for (const dependency of result.dependencies) {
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
    if (!last) return;
    for (const dependency of last.dependencies) this.dependents.get(dependency)?.delete(id);
    this.handed.delete(id);
    this.operations.delete(id);
  }

  private remember(file: string): void {
    const time = mtime(file);
    if (time !== undefined) this.seen.set(file, time);
  }
}

/** What a module compiled to, diagnostics included (a warning is shown where the module is transformed). */
function digestOf(result: SessionResult | undefined): string {
  if (!result) return '';
  const hash = createHash('sha256').update(result.code ?? '\0');
  for (const diagnostic of result.diagnostics) {
    hash.update(`\0${diagnostic.severity}:${diagnostic.code}:${diagnostic.file}:${diagnostic.start}:${diagnostic.end}:${diagnostic.message}`);
  }
  return hash.digest('hex');
}

function readText(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

function realpath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function mtime(file: string): number | undefined {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return undefined;
  }
}
