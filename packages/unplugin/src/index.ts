import { BuildSession, isBelow, type BuildOptions, type Diagnostic } from '@tactiql/compiler';
import { existsSync, readdirSync, type Dirent } from 'node:fs';
import { dirname, join } from 'node:path';
import { createUnplugin, type UnpluginBuildContext, type UnpluginContext, type UnpluginInstance } from 'unplugin';
import type { TactiqlUnpluginOptions } from './options.ts';

export type { TactiqlUnpluginOptions } from './options.ts';

/** Shared sessions being started: the compilers that share one wait for the same start. */
const starting = new WeakMap<BuildSession, Promise<void>>();

const SOURCE = /\.[cm]?[jt]sx?$/;
/** A module of one, also with a query (a code splitter's part of a file: the session tells which it compiles). */
const MODULE = /\.[cm]?[jt]sx?(?:\?.*)?$/;

/** What a webpack or Rspack compiler is to this plugin. */
interface WebpackLike {
  context: string;
  options: { mode?: string };
  watchMode?: boolean;
  hooks: Record<'afterEmit' | 'done' | 'watchClose', { tap(name: string, fn: (...args: never[]) => void): void }> &
    Partial<Record<'watchRun' | 'shouldEmit', { tap(name: string, fn: (...args: never[]) => void): void }>>;
}

/** esbuild watches directory entries one level deep. Include existing subdirectories so
 * a new reader anywhere under a tsconfig include root starts a build. A new directory
 * changes its parent's entries, and the next build registers it too. */
function esbuildWatchDirectories(roots: string[]): string[] {
  const parents = new Set<string>();
  const directories: string[] = [];
  for (const root of roots) {
    let existing = root;
    while (!existsSync(existing) && existing !== dirname(existing)) existing = dirname(existing);
    if (existing === root) directories.push(root);
    else parents.add(existing); // A missing include root needs only its nearest parent's entries watched.
  }
  for (const directory of directories) {
    let entries: Dirent[];
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES') continue;
      throw error;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name !== 'node_modules' && !entry.name.startsWith('.')) directories.push(join(directory, entry.name));
    }
  }
  return [...new Set([...directories, ...parents])];
}

/** What the loader of a module is to this plugin, in webpack and Rspack. */
interface LoaderLike {
  cacheable(flag: boolean): void;
}

/** What an output of Rollup or Rolldown is to this plugin. */
interface OutputLike {
  dir?: string;
  file?: string;
}

/**
 * The tactiql compiler for bundlers without Vite: the same as `@tactiql/vite-plugin` in a
 * build. Generates the schema module when the build starts, compiles the project's
 * modules, fails the build on diagnostics, and writes the persisted manifest.
 */
const bundlers = createUnplugin<TactiqlUnpluginOptions | undefined, false>((options = {}, meta) => {
  const shared = options.session;
  const session = shared ?? new BuildSession(options);
  /**
   * Ends the session, unless it is shared: its owner does. A snapshot write a watch build scheduled is made first, whole:
   * a watch stopped right after a build writes what it changed.
   */
  const close = () => {
    if (shared) return;
    session.flushSnapshot();
    session.close();
  };
  /**
   * Watch mode: the operations snapshot kept current after each build. Written in steps once the build settles (see
   * `BuildSession.scheduleSnapshot`), between the bundler's other work: a dev server in the same process (webpack's,
   * Rspack's) answers a request meanwhile after one step at most, not after the whole write.
   */
  const keepSnapshot = () => void session.scheduleSnapshot();
  const framework = meta.framework;
  const pending: { file: string; event: 'create' | 'update' | 'delete' }[] = [];
  let watchWebpack = false;
  let unavailable = false;
  let root = options.root;
  let production = options.production;
  /** Modules to compile again although their own file did not change (see `changed`). */
  const stale = new Set<string>();
  /**
   * Modules this session compiled. Rollup's `cache` option hands a new build the modules
   * an earlier one transformed, reused when their own text is the same: what changed in
   * the modules their output depends on in between, nothing told this session.
   */
  const compiled = new Set<string>();
  /**
   * Rollup's watch mode: the modules the last build compiled, and whether it failed. A build
   * that fails leaves the next one the cache of the last build that succeeded, whose outputs
   * of these modules are older than what this session compiled them to and holds operations
   * of (the manifest): the next build compiles them again, also when their own text is what
   * it was in that build. Transforms under way when a build fails still end after it.
   */
  const lastBuild = new Set<string>();
  let lastBuildFailed = false;
  /**
   * Rollup's watch mode: the directories watched (see `buildStart`), and the dependencies in
   * them a build watched. Rollup unwatches a file a later build does not name, and its watcher
   * (chokidar) then ignores that path in a watched directory too: a file an import could
   * resolve to that appears after the import resolved elsewhere, an edit of a module that no
   * longer feeds the build but can again. Each build names them again.
   */
  let watchedDirectories: readonly string[] = [];
  const kept = new Set<string>();
  const inWatched = (file: string) => watchedDirectories.some((directory) => isBelow(directory, file));

  /** A diagnostic as the bundler prints it best: Rollup shows a frame, the others only a message. */
  const report = (context: UnpluginContext, diagnostic: Diagnostic, id: string, code: string) => {
    const message = session.message(diagnostic, id, code);
    const value = framework === 'rollup' || framework === 'rolldown' || framework === 'vite'
      ? { message: message.message, id: message.id, loc: message.loc, frame: message.frame }
      : framework === 'esbuild'
        ? { message: `${message.message}\n${message.frame}`, id: message.id, loc: message.loc }
        : { message: message.text };
    if (diagnostic.severity === 'error') context.error(value);
    else context.warn(value);
  };

  /** Rollup and Rolldown: emitted into the output when the manifest is inside it, written as configured otherwise. */
  function generateBundle(this: { emitFile(file: { type: 'asset'; fileName: string; source: string }): unknown }, output: OutputLike) {
    if (session.failed || !session.config?.persisted) return;
    const asset = session.manifestAsset([output.dir ?? (output.file && dirname(output.file))]);
    if (asset) this.emitFile({ type: 'asset', fileName: asset, source: session.manifest() });
    else session.writeManifest();
  }

  /** In watch mode the compiler stays up between builds; otherwise its type checker process ends with the build. */
  function webpack(compiler: WebpackLike) {
    root ??= compiler.context;
    production ??= compiler.options.mode === 'production';
    compiler.hooks.afterEmit.tap('tactiql', () => {
      if (!session.failed && session.config?.persisted) session.writeManifest();
      // Watch mode (webpack --watch, a dev server, next dev): the operations snapshot kept current.
      if (compiler.watchMode && !session.failed) keepSnapshot();
    });
    compiler.hooks.done.tap('tactiql', () => {
      if (!compiler.watchMode) close();
    });
    // Watch mode: notes, as a dev server has them (a one-off build has none).
    compiler.hooks.watchRun?.tap('tactiql', () => {
      watchWebpack = !!compiler.hooks.shouldEmit;
      session.watching();
    });
    compiler.hooks.shouldEmit?.tap('tactiql', () => unavailable ? false : undefined);
    compiler.hooks.watchClose.tap('tactiql', close);
  }

  /** The current build's modules can't list inputs only the failed config read. */
  function watchInputs(context: UnpluginBuildContext, rollupWatch?: boolean) {
    const native = watchWebpack && context.getNativeBuildContext?.();
    if (native && (native.framework === 'webpack' || native.framework === 'rspack') && native.compilation) {
      for (const file of session.startupFiles) {
        if (existsSync(file)) native.compilation.fileDependencies.add(file);
        else native.compilation.missingDependencies.add(file);
      }
      return native.compilation;
    }
    if (framework !== 'esbuild') {
      for (const file of rollupWatch ? session.watchStartupFiles() : session.startupFiles) context.addWatchFile(file);
    }
    return undefined;
  }

  /** Throwing from webpack's or Rspack's make hook ends the watch before it
   * registers dependencies. Fail the compilation and withhold its output instead. */
  function failedStart(context: UnpluginBuildContext, error: unknown, rollupWatch?: boolean): void {
    const compilation = watchInputs(context, rollupWatch);
    if (!compilation) throw error;
    unavailable = true;
    compilation.errors.push(error instanceof Error ? error : new Error(String(error)));
  }

  return {
    name: 'tactiql',
    enforce: 'pre',

    async buildStart(this: UnpluginBuildContext) {
      if (lastBuildFailed) for (const module of lastBuild) stale.add(module);
      lastBuild.clear();
      lastBuildFailed = false;
      // Rollup's and Rolldown's watch mode: notes, as a dev server has them (a one-off build has none).
      const rollupWatch = (framework === 'rollup' || framework === 'rolldown') &&
        (this as { meta?: { watchMode?: boolean } }).meta?.watchMode;
      if (rollupWatch) session.watching();
      unavailable = false;
      const updates = pending.splice(0);
      if (session.compiler) {
        // A rebuild in watch mode (or of an esbuild context): catch up with what changed on
        // disk, files created in the project and deleted from it included.
        try {
          if (updates.length) for (const module of session.changed(updates)) stale.add(module);
          for (const module of session.rebuild()) stale.add(module);
        } catch (error) {
          return failedStart(this, error, rollupWatch);
        }
      } else {
        let started = shared && starting.get(shared);
        if (!started) {
          // Rollup and Rolldown keep no module's output for the next build; webpack's and Rspack's caches do.
          const once = (framework === 'rollup' || framework === 'rolldown') && !rollupWatch;
          started = session.start(root ?? process.cwd(), { serve: false, production: production ?? process.env.NODE_ENV === 'production', once });
          if (shared) starting.set(shared, started);
        }
        try {
          await started;
        } catch (error) {
          return failedStart(this, error, rollupWatch);
        } finally {
          // Share the attempt only while it is running. After a failed
          // start the next build must read the corrected files again.
          if (shared && starting.get(shared) === started) starting.delete(shared);
        }
        compiled.clear();
      }
      // esbuild only watches files from `transform` (below). Watch files are per build.
      if (session.configError) watchInputs(this, rollupWatch);
      if (framework !== 'esbuild') for (const file of session.schemaFiles) this.addWatchFile(file);
      // Rollup and Rolldown watch only the files a build read, and a module they do not
      // bundle can feed a definition or context they do: the project's directories too.
      if (rollupWatch) {
        watchedDirectories = session.watchDirectories();
        for (const directory of watchedDirectories) this.addWatchFile(directory);
        // A package the project imports that is not installed yet: its imports resolve when it is.
        for (const directory of session.missingPackages()) this.addWatchFile(directory);
        if (framework === 'rollup') for (const file of kept) this.addWatchFile(file);
      }
    },

    transform: {
      filter: { id: { include: MODULE, exclude: /[\\/]node_modules[\\/]/ } },
      handler(this: UnpluginBuildContext & UnpluginContext, code: string, id: string) {
        if (unavailable) {
          // This compilation cannot emit. Do not have webpack try (and cache a
          // failure) to resolve the generated module before it can be written.
          (this.getNativeBuildContext?.() as { loaderContext?: LoaderLike } | undefined)?.loaderContext?.cacheable(false);
          return { code: '' };
        }
        stale.delete(id);
        const result = session.transform(id, code);
        if (!result) return;
        compiled.add(id);
        if (framework === 'rollup') lastBuild.add(id);
        // A file dependency invalidates the module in webpack's and Rspack's caches, in
        // memory and on disk.
        for (const dependency of result.dependencies) {
          this.addWatchFile(dependency);
          if (framework === 'rollup' && inWatched(dependency)) kept.add(dependency);
        }
        // A module with operations also holds the reads of a module that only starts
        // running them (a new reader of a definition, a new caller of a hook), and a module
        // that searched its importers or looked a member up by name can be changed by a module
        // that starts importing, calling or writing it (`watchesEveryFile`): a change of a file
        // it has no dependency on. Webpack and Rspack build it every time instead.
        if ((result.operations.length || result.watchesEveryFile) && (framework === 'webpack' || framework === 'rspack')) {
          (this.getNativeBuildContext?.() as { loaderContext?: LoaderLike } | undefined)?.loaderContext?.cacheable(false);
        }
        if (framework === 'esbuild') for (const file of session.schemaFiles) this.addWatchFile(file);
        for (const diagnostic of result.diagnostics) if (diagnostic.severity !== 'note') report(this, diagnostic, id, code);
        // A note once, on the compile that introduces it, in a watched build only (see `SessionResult.notes`).
        for (const note of result.notes) report(this, note, id, code);
        if (result.code === undefined) return;
        return { code: result.code, map: result.map as never };
      },
    },

    watchChange(id, change) {
      // Reload in buildStart so a failed reload can register watch files
      // for a deleted schema and fail only the current compilation.
      if (watchWebpack || framework === 'rollup' || framework === 'rolldown') {
        pending.push({ file: id, event: change.event });
        return;
      }
      for (const module of session.changed([{ file: id, event: change.event }])) stale.add(module);
    },

    buildEnd(this: UnpluginBuildContext, error?: unknown) {
      if (error) lastBuildFailed = true;
      // Operations renamed since the committed snapshot: said once, as `tactiql codegen --check` says it.
      const renamed = !error && session.renameNote();
      if (renamed) session.log(renamed);
      // Rollup and Rolldown run hooks with their own context, which says whether they watch.
      const watching = (this as { meta?: { watchMode?: boolean } }).meta?.watchMode;
      // Watch mode: the operations snapshot kept current after each build.
      if ((framework === 'rollup' || framework === 'rolldown') && watching && !session.failed) keepSnapshot();
      if ((framework === 'rollup' || framework === 'rolldown') && !watching) close();
    },

    rollup: {
      // A module whose reads land in a changed module's query is compiled again, and so is
      // one from the cache of an earlier build.
      shouldTransformCachedModule: ({ id }: { id: string }) => stale.has(id) || (session.accepts(id) && !compiled.has(id)),
      generateBundle,
      closeWatcher: close,
    },
    rolldown: {
      generateBundle,
      closeWatcher: close,
    },

    esbuild: {
      onLoadFilter: SOURCE,
      setup(build) {
        const { absWorkingDir, define } = build.initialOptions;
        root ??= absWorkingDir;
        production ??= define?.['process.env.NODE_ENV'] === '"production"' || undefined;
        // esbuild has no asset to emit: the manifest is written as configured.
        // esbuild does not say whether a context watches: the builds after its first are
        // rebuilds (watch, serve, rebuild()), which keep the operations snapshot current.
        let builds = 0;
        build.onEnd((result) => {
          if (!result.errors.length && !session.failed && session.config?.persisted) session.writeManifest();
          if (++builds > 1 && !result.errors.length && !session.failed) keepSnapshot();
          // A build after this one is a rebuild of a context (watch, serve, rebuild()): notes from then on.
          session.watching();
        });
        // After `build()`, or when a context (watch, serve) is disposed.
        build.onDispose(close);
      },
    },

    webpack: webpack as never,
    rspack: webpack as never,
  };
});

export const tactiql: UnpluginInstance<TactiqlUnpluginOptions | undefined, false> = {
  ...bundlers,
  esbuild(options = {}) {
    return {
      name: 'tactiql',
      setup(build) {
        const session = options.session ?? new BuildSession(options);
        const plugin = bundlers.esbuild({ ...options, session });
        let registered = false;
        build.onStart(() => { registered = false; });
        // A snapshot write a rebuild scheduled is made first (see `close` above).
        if (!options.session) build.onDispose(() => {
          session.flushSnapshot();
          session.close();
        });
        // unplugin supplies file dependencies but cannot return esbuild's watchDirs.
        // Attach both lists to the first module it handles in each build. Returning a
        // separate onLoad result would bypass the remaining loaders for that module.
        return plugin.setup({
          ...build,
          onLoad(filter, load) {
            build.onLoad(filter, async (args) => {
              // esbuild still loads the entry after onStart fails. Watch the inputs
              // that can fix startup, without taking over the load from esbuild.
              if (!registered && session.failed) return { watchFiles: [...session.startupFiles] };
              const result = await load(args);
              if (!result || registered) return result;
              registered = true;
              return {
                ...result,
                watchFiles: [...(result.watchFiles ?? []), ...session.watchProjectFiles(), ...(session.configError ? session.startupFiles : [])],
                watchDirs: [...(result.watchDirs ?? []), ...esbuildWatchDirectories(session.watchDirectories(true))],
              };
            });
          },
        });
      },
    };
  },
};

export default tactiql;
export type { BuildOptions };
