import { realpathSync, unwatchFile, watchFile } from 'node:fs';
import { relative, isAbsolute } from 'node:path';
import { BuildSession, fileStamp, inNodeModules, type BuildOptions, type Diagnostic } from '@tactiql/compiler';
import type { EnvironmentModuleNode, FSWatcher, Plugin, ResolvedConfig, ViteDevServer } from 'vite';

export type TactiqlPluginOptions = BuildOptions;

type ChangeEvent = 'create' | 'update' | 'delete';

const SOURCE = /\.[cm]?[jt]sx?$/;

/** What Vitest's `configureVitest` hook passes to this plugin (Vitest is not a dependency). */
interface VitestContext {
  vitest: { watcher: { onFileChange(file: string): void } };
  project: { vite: { watcher: FSWatcher } };
  defineCacheKeyGenerator?(generator: (context: { id: string; sourceCode: string }) => string | false | undefined): void;
}

export default function tactiql(options: TactiqlPluginOptions = {}): Plugin {
  const session = new BuildSession(options);
  let vite: ResolvedConfig;
  /** The root the dev server watches, by its real path (the compiler's names for files). */
  let root = '';
  /**
   * The last change of each file the compiler heard of, and the modules whose output it
   * changed: several hooks and watchers report the same one (`hotUpdate` runs once per
   * environment), and each must get the same modules, also after another environment
   * compiled them again.
   */
  const heard = new Map<string, { stamp: string; affected: string[] }>();

  /** Tells the compiler about a change once; returns the modules whose output changes with it. */
  function changed(file: string, event: ChangeEvent): string[] {
    const stamp = `${event}@${event === 'delete' ? '' : fileStamp(file)}`;
    const last = heard.get(file);
    if (last?.stamp === stamp) return last.affected;
    const affected = session.changed([{ file, event }]);
    heard.set(file, { stamp, affected });
    return affected;
  }

  /** The dev server, and the files it does not watch whose change is a change of every module (see `watchOutside`). */
  let server: ViteDevServer | undefined;
  const outside = new Set<string>();
  /** The environments of `server` that closed. */
  const ended = new Set<string>();

  /**
   * The tsconfig a project extends from a package, a config file outside the root, a
   * package the project imports that is not installed yet: files whose change changes the
   * output of every module, which the dev server's watcher does not see (it leaves out
   * `node_modules`). They are polled, and a change goes to the
   * dev server's watcher as one of its own, so it reaches `hotUpdate`.
   */
  function watchOutside(): void {
    if (!server || !session.compiler) return;
    const files = new Set([...session.compiler.configFiles().filter((file) => !watchedByServer(file)), ...session.missingPackages()]);
    if (session.configError) for (const file of session.startupFiles) if (!watchedByServer(file)) files.add(file);
    for (const file of outside) {
      if (files.has(file)) continue;
      unwatchFile(file);
      outside.delete(file);
    }
    for (const file of files) {
      if (outside.has(file)) continue;
      outside.add(file);
      const watcher = server.watcher;
      watchFile(file, { interval: 300, persistent: false }, (now, before) => {
        if (fileStamp(now) !== fileStamp(before)) watcher.emit(now.nlink ? 'change' : 'unlink', file);
      });
    }
  }

  function unwatchOutside(): void {
    for (const file of outside) unwatchFile(file);
    outside.clear();
  }

  /** Vitest runs this plugin (`configureVitest`): its runs never write the snapshot. */
  let inVitest = false;
  /** Whether this run keeps the operations snapshot current: a dev server or a watch build, not Vitest's. */
  function keepsSnapshot(watch: boolean): boolean {
    return (vite.command === 'serve' || watch) && !inVitest;
  }

  /** Whether the dev server's own watcher sees a file: under its root, outside `node_modules`. */
  function watchedByServer(file: string): boolean {
    const path = relative(root, file);
    return !!path && !path.startsWith('..') && !isAbsolute(path) && !inNodeModules(file);
  }

  const plugin: Plugin & { configureVitest(context: VitestContext): void } = {
    name: 'tactiql',
    enforce: 'pre',

    configureServer(devServer) {
      server = devServer;
      ended.clear();
      holdWhileAnswering(session, devServer);
      // A save is answered without the modules whose operations select what every query reads on a type (a shared
      // subscription's or mutation's result): finding what that is now analyses every module the save can reach. They
      // are compiled after it, in steps as the snapshot is, and those that changed come as an update of their own. Not
      // without hot updates, nor under Vitest (see `configureVitest`), which hear of a module only when a change does.
      if (devServer.config.server.hmr !== false && !inVitest) session.followUp = reloadLeftBehind(devServer);
    },

    configResolved(resolved) {
      vite = resolved;
      root = realpath(resolved.root);
      // A config that does not load while it runs, said where Vite says things.
      session.log = (message) => resolved.logger.warn(message, { timestamp: true });
    },

    async buildStart() {
      const watch = vite.command === 'build' && !!this.meta.watchMode;
      try {
        if (watch && session.compiler) {
          // `vite build --watch`: the compiler stays up between builds, and each catches up
          // with what changed on disk (the bundler transforms the modules again).
          session.rebuild();
        } else {
          // Vite's `isProduction` is what its client builds define `NODE_ENV` as: stripping
          // documents follows the mode the runtime will see.
          // In a dev server with hot updates, a module that holds live queries disposes them
          // when an update replaces it (see `TransformOptions.hot`).
          const serve = vite.command === 'serve';
          // (An app's own `define` of it is what its code sees: `vite build` with NODE_ENV defined as "development".)
          const defined: unknown = vite.define?.['process.env.NODE_ENV'];
          const production = typeof defined === 'string' ? defined === '"production"' : vite.isProduction;
          await session.start(vite.root, { serve, production, hot: serve && vite.server.hmr !== false });
          heard.clear();
        }
      } catch (error) {
        // A broken schema can stop a build before any module is transformed.
        if (watch) for (const file of session.watchStartupFiles()) this.addWatchFile(file);
        throw error;
      }
      // Watch files are per build. A build watches only the files it read, and a module it
      // does not bundle can feed a definition or context it does: the project's directories too.
      for (const file of watch && session.configError ? session.watchStartupFiles() : session.schemaFiles) this.addWatchFile(file);
      if (watch) for (const directory of session.watchDirectories()) this.addWatchFile(directory);
      watchOutside();
      // The operations snapshot, kept current while the dev server or a watch build runs (not
      // in a build, and not under Vitest, whose runs would rewrite it mid-test).
      if (keepsSnapshot(watch)) session.scheduleSnapshot();
    },

    // Before every other plugin's, wherever it is in the list: one that takes a file apart (a code splitter) leaves text
    // that is no longer what the type checker reads.
    transform: {
      order: 'pre',
      handler(code, id) {
        const result = session.transform(id, code, holderOf(this.environment.name, id));
        if (!result) return;
        // Vite shows the frame (code frame, related locations, help) under the message.
        const message = (diagnostic: Diagnostic) => {
          const { text: _, ...error } = session.message(diagnostic, id, code);
          return error;
        };
        // A note once, on the compile that introduces it (see `SessionResult.notes`).
        for (const diagnostic of [...result.warnings, ...result.notes]) this.warn(message(diagnostic));
        if (result.errors.length) this.error(message(result.errors[0]!));
        // The files its output depends on. The dev server watches its root itself and hears
        // of a change through `hotUpdate`, which names the modules whose output it changes: a
        // watch file there would make Vite compile again every module that lists it.
        for (const dependency of result.dependencies) {
          if (vite.command !== 'serve' || !watchedByServer(dependency)) this.addWatchFile(dependency);
        }
        if (result.code === undefined) return;
        return { code: result.code, map: result.map as never };
      },
    },

    hotUpdate({ type, file }) {
      // The hook runs once per environment; the compiler only needs to hear it once.
      const affected = changed(file, type);
      // What the tsconfig extends, or the config imports, may be other files now.
      watchOutside();
      // A module, the schema, or a file modules depend on (a tsconfig, a package that appears): the
      // snapshot may change (a write of the snapshot itself is none of these).
      if (keepsSnapshot(false) && (SOURCE.test(file) || session.schemaFiles.includes(file) || affected.length)) session.scheduleSnapshot();
      const graph = this.environment.moduleGraph;
      // Those the save left behind (see `followUp`): until they come, a request for one compiles it anew.
      for (const id of session.behindModules()) for (const module of graph.getModulesByFile(id) ?? []) graph.invalidateModule(module);
      if (!affected.length) return;
      // A fragment change alters the query text embedded in the modules that spread it.
      const modules = new Set<EnvironmentModuleNode>(graph.getModulesByFile(file));
      for (const dependent of affected) {
        for (const module of graph.getModulesByFile(dependent) ?? []) {
          // Vite keeps the result of a transform that started before an HMR update and ends
          // after it (it compares with the time of the last other invalidation): that result
          // was compiled before the change. Vite invalidates the changed file itself this way.
          graph.invalidateModule(module);
          modules.add(module);
        }
      }
      return [...modules];
    },

    /**
     * Vitest. Its module cache on disk (`fsModuleCache`) keys a module by its own text,
     * but a definition's document holds what its readers read and a component's the
     * fragments of its children: the compiled output is part of the key. Vitest runs Vite
     * without HMR, so `hotUpdate` never runs there: in watch mode the plugin follows the
     * files itself, and hands Vitest the modules whose output changed as changed files,
     * which drops them from its module graph and memory and reruns the tests importing them.
     */
    configureVitest({ vitest, project, defineCacheKeyGenerator }) {
      inVitest = true;
      // Vite can start the build (`buildStart`, which schedules the write) before Vitest calls this, and set up its
      // server (`configureServer`): each module whose output a change changes is handed to Vitest with the change.
      session.cancelSnapshot();
      session.followUp = undefined;
      defineCacheKeyGenerator?.(({ id, sourceCode }) => session.cacheKey(id, sourceCode));
      const follow = (event: ChangeEvent) => (file: string) => {
        for (const module of changed(file, event)) vitest.watcher.onFileChange(module);
      };
      const watcher = project.vite.watcher;
      watcher.on('change', follow('update'));
      watcher.on('add', follow('create'));
      watcher.on('unlink', follow('delete'));
    },

    // A manifest inside the output directory, or inside `public/` (copied into it before
    // the manifest exists), is emitted into the build output; after Vite drops the assets
    // of SSR builds, so they get it too. Any other path is written as configured.
    generateBundle: {
      order: 'post',
      handler(output) {
        if (!vite || vite.command !== 'build' || session.failed) return;
        // Operations renamed since the committed snapshot: said once a build, as `tactiql codegen --check` says it.
        const renamed = session.renameNote();
        if (renamed) this.warn(renamed);
        if (!session.config.persisted) return;
        const build = this.environment.config.build;
        const asset = session.manifestAsset([output.dir, build.copyPublicDir && vite.publicDir]);
        if (asset) this.emitFile({ type: 'asset', fileName: asset, source: session.manifest() });
      },
    },

    writeBundle(output) {
      if (vite.command !== 'build' || session.failed || !session.config.persisted) return;
      const build = this.environment.config.build;
      if (!session.manifestAsset([output.dir, build.copyPublicDir && vite.publicDir])) session.writeManifest();
    },

    closeBundle() {
      if (vite.command === 'build' && !this.meta.watchMode) session.close();
      // A dev server that closes: what it had left to do is dropped, so it writes no snapshot over the next one's, and
      // its checker ends with its last environment, whose transforms are done by then. Not one this plugin has a newer
      // server for: a restart of a server made with this instance starts the new one first, on the same session.
      if (server?.environments[this.environment.name] !== this.environment) return;
      unwatchOutside();
      session.cancelSnapshot();
      session.followUp = undefined;
      ended.add(this.environment.name);
      if (Object.keys(server.environments).every((name) => ended.has(name))) session.close({ manifest: false });
    },

    closeWatcher() {
      unwatchOutside();
      session.close();
    },
  };
  return plugin;
}

// The snapshot is written in steps between requests (`scheduleSnapshot`): none runs from when a request comes until
// its answer starts, so a page waits for one step at most. Not until it ends: a stream of events (a proxied
// subscription) stays open for as long as the page does.
function holdWhileAnswering(session: BuildSession, devServer: ViteDevServer): void {
  devServer.middlewares.use((_request, response, next) => {
    const release = session.hold();
    const writeHead = response.writeHead;
    response.writeHead = function (this: typeof response, ...args: unknown[]) {
      release();
      return (writeHead as (...args: unknown[]) => typeof response).apply(this, args);
    } as typeof writeHead;
    response.once('close', release);
    next();
  });
}

/** Who holds what a transform gave: an environment, by the module's query (a part of a file is a module of its own). */
function holderOf(environment: string, id: string): string {
  return id.includes('?') ? environment + id.slice(id.indexOf('?')) : environment;
}

/** Sends each module a save left behind (see `BuildSession.followUp`) to every environment of the dev server, as an update of its own. */
function reloadLeftBehind(devServer: ViteDevServer): NonNullable<BuildSession['followUp']> {
  return (modules) => {
    for (const environment of Object.values(devServer.environments)) {
      for (const [id, holders] of modules) {
        // One that asked for it since the save has it: another's request (a render on the server) is not the browser's.
        for (const module of environment.moduleGraph.getModulesByFile(id) ?? []) {
          if (!holders.has(holderOf(environment.name, module.id ?? id))) void environment.reloadModule(module);
        }
      }
    }
  };
}

function realpath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

export { tactiql };
