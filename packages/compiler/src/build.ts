import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative } from 'node:path';
import { Compiler, type LinkedOperation, type TransformResult } from './compiler.ts';
import { loadConfig, resolveConfig, type NogqlConfig, type ResolvedConfig } from './config.ts';
import { formatDiagnostic, type Diagnostic } from './diagnostics.ts';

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
}

export interface BuildMode {
  /** A dev server (Vite's `serve`) rather than a build. */
  serve: boolean;
  /** A production build: Vite's or webpack's `mode`, else `NODE_ENV`. */
  production: boolean;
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

type SessionResult = TransformResult & { errors: Diagnostic[]; warnings: Diagnostic[] };

export class BuildSession {
  readonly options: BuildOptions;
  config!: ResolvedConfig;
  compiler: Compiler | undefined;
  mode: BuildMode = { serve: false, production: false };
  /** Whether a module reported an error since the build started: no manifest then. */
  failed = false;
  /** Modules whose compiled output embeds fragments of the keyed module. */
  private dependents = new Map<string, Set<string>>();
  /** The operations each compiled module contains, so a module that changes replaces its own. */
  private operations = new Map<string, readonly LinkedOperation[]>();
  /** Modification times of the files the compiler has read, to find changes between builds. */
  private seen = new Map<string, number>();
  /**
   * Results `cacheKey` compiled, by module, for the `transform` of the same text that
   * follows when the cache misses: a module is compiled once per load. Dropped on any
   * change, since another module's change can change this one's output.
   */
  private prepared = new Map<string, { code: string; result: SessionResult | undefined }>();

  constructor(options: BuildOptions = {}) {
    this.options = options;
  }

  /** Loads the config, generates the schema module and starts the compiler. */
  async start(root: string, mode: BuildMode): Promise<void> {
    this.mode = mode;
    this.failed = false;
    const { config } = this.options;
    // Bundlers name modules by their real path; the project's files must have the same names.
    const real = realpath(root);
    this.config = typeof config === 'object' ? resolveConfig(config, real) : await loadConfig(real, config);
    this.compiler?.close();
    this.compiler = await Compiler.create(this.config);
    this.dependents.clear();
    this.operations.clear();
    this.seen.clear();
    this.prepared.clear();
    for (const file of this.config.schema) this.remember(file);
  }

  /** A new build of a running session (watch mode): catches up with what changed on disk. */
  rebuild(): void {
    this.failed = false;
    if (!this.compiler) return;
    const changed: string[] = [];
    const deleted: string[] = [];
    for (const [file, time] of this.seen) {
      const now = mtime(file);
      if (now === time) continue;
      if (now === undefined) deleted.push(file);
      else changed.push(file);
    }
    this.changed([...changed.map((file) => ({ file, event: 'update' as const })), ...deleted.map((file) => ({ file, event: 'delete' as const }))]);
  }

  get schemaFiles(): readonly string[] {
    return this.config.schema;
  }

  /** Whether a module is one the compiler may rewrite. */
  accepts(id: string): boolean {
    return !!this.compiler && !id.includes('?') && !id.includes('\0') && SOURCE.test(id) && !id.includes('/node_modules/') && id !== this.config.output;
  }

  /** Compiles a module; undefined when it is not one of the project's. */
  transform(id: string, code: string): SessionResult | undefined {
    if (!this.compiler || !this.accepts(id)) return undefined;
    const prepared = this.prepared.get(id);
    if (prepared) {
      this.prepared.delete(id);
      if (prepared.code === code) return prepared.result;
    }
    const result = this.compiler.transform(id, code, {
      verify: this.options.verify ?? this.mode.serve,
      stripDocuments: stripsDocuments(this.config, this.mode),
    });
    if (!result) return undefined;
    this.remember(id);
    // What the compiler made of a module also depends on the schema (the fields it has,
    // its key fields, the types a response can contain), though it is no module.
    const dependencies = result.code !== undefined || result.diagnostics.length
      ? [...new Set([...result.dependencies, ...this.config.schema])]
      : result.dependencies;
    for (const dependency of dependencies) {
      this.remember(dependency);
      let modules = this.dependents.get(dependency);
      if (!modules) this.dependents.set(dependency, (modules = new Set()));
      modules.add(id);
    }
    this.operations.set(id, result.operations);
    const errors = result.diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
    if (errors.length) this.failed = true;
    return { ...result, dependencies, errors, warnings: result.diagnostics.filter((diagnostic) => diagnostic.severity !== 'error') };
  }

  /**
   * What a persistent transform cache (Vitest's `fsModuleCache`) must mix into a module's
   * key besides its own text: a module's output also depends on other modules (a
   * definition's document holds what its readers read, a component's the fragments of
   * the components it renders), so the key is a digest of the output itself. Undefined
   * for a module nogql leaves as it is, false (do not cache) for one with errors or
   * before the session started. The result is kept for the `transform` that follows.
   */
  cacheKey(id: string, code: string): string | false | undefined {
    if (!this.compiler) return false;
    if (!this.accepts(id)) return undefined;
    const result = this.transform(id, code);
    this.prepared.set(id, { code, result });
    if (!result) return undefined;
    if (result.errors.length) return false;
    if (result.code === undefined) return undefined;
    const verify = this.options.verify ?? this.mode.serve;
    const strip = stripsDocuments(this.config, this.mode);
    const digest = createHash('sha256').update(result.code).digest('hex');
    return `nogql:${verify ? 'verify' : ''}:${strip ? 'strip' : ''}:${digest}`;
  }

  /**
   * Brings the compiler up to date with files that changed (watch mode, hot updates);
   * returns the modules whose compiled output changes with them (see `affected`).
   */
  changed(changes: readonly { file: string; event: 'create' | 'update' | 'delete' }[]): string[] {
    const compiler = this.compiler;
    if (!compiler || !changes.length) return [];
    this.prepared.clear();
    const created: string[] = [];
    const updated: string[] = [];
    const deleted: string[] = [];
    let schema = false;
    for (const { file, event } of changes) {
      if (event === 'delete') {
        this.operations.delete(file);
        this.seen.delete(file);
      } else {
        this.remember(file);
      }
      if (this.config.schema.includes(file)) schema = true;
      // The checker only looks at files it was told about: a new file is otherwise
      // served uncompiled until the next restart.
      else if (SOURCE.test(file)) (event === 'create' ? created : event === 'delete' ? deleted : updated).push(file);
    }
    if (schema) compiler.reloadSchema();
    if (created.length || updated.length || deleted.length) compiler.update({ created, changed: updated, deleted });
    return this.affected(changes.map((change) => change.file));
  }

  /**
   * The modules whose compiled output changes with these files: those that spread their
   * fragments, and those whose reads land in a query of theirs.
   */
  affected(files: readonly string[]): string[] {
    const compiler = this.compiler;
    if (!compiler) return [];
    const affected = new Set<string>();
    for (const file of files) {
      for (const dependent of this.dependents.get(file) ?? []) affected.add(dependent);
      // Reads of data a called hook returns land in that hook's query, even when this
      // module just started calling it and is not one of its dependencies yet.
      if (SOURCE.test(file) && !file.includes('/node_modules/')) for (const dependent of compiler.dependentsOf(file)) affected.add(dependent);
    }
    return [...affected];
  }

  /**
   * The persisted manifest (`{ id: document }`) of what was compiled. Throws when two
   * operations share a name: servers and tooling tell operations apart by name.
   */
  manifest(): string {
    const manifest: Record<string, string> = {};
    const named = new Map<string, LinkedOperation>();
    const all = [...this.operations.values()].flat().sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1));
    for (const operation of all) {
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

  close(): void {
    this.prepared.clear();
    this.compiler?.close();
    this.compiler = undefined;
  }

  private remember(file: string): void {
    const time = mtime(file);
    if (time !== undefined) this.seen.set(file, time);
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
