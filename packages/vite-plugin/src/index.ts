import { statSync } from 'node:fs';
import { BuildSession, type BuildOptions, type Diagnostic } from '@nogql/compiler';
import type { EnvironmentModuleNode, FSWatcher, Plugin, ResolvedConfig } from 'vite';

export type NogqlPluginOptions = BuildOptions;

type ChangeEvent = 'create' | 'update' | 'delete';

/** What Vitest's `configureVitest` hook passes to this plugin (Vitest is not a dependency). */
interface VitestContext {
  vitest: { watcher: { onFileChange(file: string): void } };
  project: { vite: { watcher: FSWatcher } };
  defineCacheKeyGenerator?(generator: (context: { id: string; sourceCode: string }) => string | false | undefined): void;
}

export default function nogql(options: NogqlPluginOptions = {}): Plugin {
  const session = new BuildSession(options);
  let vite: ResolvedConfig;
  /** The last change of each file the compiler heard of: several hooks and watchers report the same one. */
  const heard = new Map<string, string>();

  /** Tells the compiler about a change once; returns the modules whose output changes with it. */
  function changed(file: string, event: ChangeEvent): string[] {
    const stamp = `${event}@${event === 'delete' ? '' : mtime(file)}`;
    if (heard.get(file) === stamp) return session.affected([file]);
    heard.set(file, stamp);
    return session.changed([{ file, event }]);
  }

  const plugin: Plugin & { configureVitest(context: VitestContext): void } = {
    name: 'nogql',
    enforce: 'pre',

    configResolved(resolved) {
      vite = resolved;
    },

    async buildStart() {
      // Vite's `isProduction` is what its client builds define `NODE_ENV` as: stripping
      // documents follows the mode the runtime will see.
      await session.start(vite.root, { serve: vite.command === 'serve', production: vite.isProduction });
      heard.clear();
      for (const file of session.schemaFiles) this.addWatchFile(file);
    },

    transform(code, id) {
      const result = session.transform(id, code);
      if (!result) return;
      // Vite shows the frame (code frame, related locations, help) under the message.
      const message = (diagnostic: Diagnostic) => {
        const { text: _, ...error } = session.message(diagnostic, id, code);
        return error;
      };
      for (const diagnostic of result.warnings) this.warn(message(diagnostic));
      if (result.errors.length) this.error(message(result.errors[0]!));
      for (const dependency of result.dependencies) this.addWatchFile(dependency);
      if (result.code === undefined) return;
      return { code: result.code, map: result.map as never };
    },

    hotUpdate({ type, file }) {
      // The hook runs once per environment; the compiler only needs to hear it once.
      const affected = changed(file, type);
      if (!affected.length) return;
      // A fragment change alters the query text embedded in the modules that spread it.
      const modules = new Set<EnvironmentModuleNode>(this.environment.moduleGraph.getModulesByFile(file));
      for (const dependent of affected) {
        for (const module of this.environment.moduleGraph.getModulesByFile(dependent) ?? []) modules.add(module);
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
        if (!vite || vite.command !== 'build' || session.failed || !session.config.persisted) return;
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
      if (vite.command === 'build') session.close();
    },
  };
  return plugin;
}

function mtime(file: string): number | undefined {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return undefined;
  }
}

export { nogql };
