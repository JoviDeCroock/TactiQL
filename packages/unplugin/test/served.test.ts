/**
 * Rollup's watch mode, esbuild's `rebuild()` and a model of webpack's watch mode against a
 * cold build: after each edit of each scenario (the Vite plugin's `served-scenarios.ts`), every module
 * of the bundle is what a new session compiles it to, and the manifest on disk is the one a
 * cold build writes.
 */
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import * as esbuild from 'esbuild';
import { watch as rollupWatch, type Plugin as RollupPlugin } from 'rollup';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit, lookUntil } from '../../../vitest.shared.ts';
import tactiqlEsbuild from '../src/esbuild.ts';
import tactiqlRollup from '../src/rollup.ts';
import { tactiql } from '../src/index.ts';
import { play, type Live } from '../../vite-plugin/test/served-play.ts';
import { errorText } from '../../vite-plugin/test/served-reference.ts';
import { backendFor, scenarios, type Tool } from '../../vite-plugin/test/served-scenarios.ts';
import { makeProject, scratch } from '../../vite-plugin/test/served.ts';
import { rollupWatch as rollupPolling, touch } from '../../vite-plugin/test/watching.ts';

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** TypeScript's order: what the compiler resolves an import to is what the bundle holds. */
const EXTENSIONS = ['.ts', '.tsx', '.d.ts', '.js', '.jsx'];
const manifestOf = (root: string) => {
  const file = join(root, 'persisted-operations.json');
  return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
};

/** Rollup reads neither TypeScript nor imports without extensions. */
function typescript(): RollupPlugin {
  return {
    name: 'typescript',
    resolveId(source, importer) {
      if (!importer || !source.startsWith('.')) return null;
      const base = join(dirname(importer), source);
      const candidates = [
        ...EXTENSIONS.filter((extension) => extension !== '.d.ts').map((extension) => base + extension),
        ...['.ts', '.tsx', '.js'].map((extension) => join(base, `index${extension}`)),
      ];
      return candidates.find((file) => existsSync(file)) ?? null;
    },
    transform(code, id) {
      if (!/\.tsx?$/.test(id)) return null;
      const result = esbuild.transformSync(code, {
        loader: id.endsWith('.tsx') ? 'tsx' : 'ts',
        jsx: 'automatic',
        format: 'esm',
        sourcemap: true,
      });
      return { code: result.code, map: result.map };
    },
  };
}

async function rollupLive(root: string): Promise<Live> {
  /** What tactiql last compiled each module to: a module Rollup takes from its cache is served as it was. */
  const compiled = new Map<string, string>();
  /** The modules of the last build, and those it transformed. */
  let modules: string[] = [];
  let transformed = new Set<string>();
  let building = true;
  let builds = 0;
  let error: unknown;
  /** Files its watcher does not see (`Live.hide`). */
  const hidden = new Set<string>();
  const ours = (id: string) => id.startsWith(`${root}/`) && !id.includes('/node_modules/');
  const record: RollupPlugin = {
    name: 'record',
    buildStart() {
      transformed = new Set();
    },
    transform(code, id) {
      if (!ours(id)) return null;
      compiled.set(relative(root, id), code);
      transformed.add(relative(root, id));
      return null;
    },
    buildEnd() {
      modules = [...this.getModuleIds()].filter((id) => id.startsWith(`${root}/`)).map((id) => relative(root, id));
    },
  };
  // A module tactiql reports an error for: the error is what is served of it (by the module
  // it compiled, not the file the diagnostic is in).
  const tactiql = tactiqlRollup({ root }) as RollupPlugin;
  const hook = tactiql.transform as
    | { handler: (this: unknown, code: string, id: string) => unknown }
    | ((this: unknown, code: string, id: string) => unknown);
  const handler = typeof hook === 'function' ? hook : hook.handler;
  const wrapped = async function (this: unknown, code: string, id: string) {
    try {
      return await handler.call(this, code, id);
    } catch (thrown) {
      if (ours(id)) {
        compiled.set(relative(root, id), errorText(thrown));
        transformed.add(relative(root, id));
      }
      throw thrown;
    }
  };
  tactiql.transform = (
    typeof hook === 'function' ? wrapped : { ...hook, handler: wrapped }
  ) as RollupPlugin['transform'];
  const watcher = rollupWatch({
    input: join(root, 'src', 'main.tsx'),
    external: (id) => !id.startsWith('.') && !id.startsWith('/') && !id.startsWith('\0'),
    plugins: [tactiql, record, typescript()],
    output: { dir: join(root, 'dist'), format: 'esm' },
    // Polling (see watching.ts), and the files a step hides (`Live.hide`) ignored.
    watch: { buildDelay: 50, chokidar: { ...rollupPolling.chokidar, ignored: (path: string) => hidden.has(path) } },
  });
  watcher.on('event', (event) => {
    if (event.code === 'START') {
      building = true;
      builds++;
      error = undefined;
    }
    if (event.code === 'END') building = false;
    if (event.code === 'ERROR') {
      building = false;
      error = event.error;
    }
    if ('result' in event && event.result) void event.result.close();
  });
  /** The changes the watcher reported, and those since the last step began (from the root). */
  let reports = 0;
  const reported = new Set<string>();
  watcher.on('change', (id) => {
    reports++;
    reported.add(relative(root, id));
  });
  /** Whether a build starts within `ms` and `ms / 100` looks (lookUntil's rule). */
  const starts = (since: number, ms: number) =>
    lookUntil(
      () => builds !== since,
      (started) => started,
      { timeout: ms, every: 100 },
    );
  let before = 0;
  return {
    async served() {
      if (building) return undefined;
      // After an error, what it compiled (an error of tactiql's included).
      const files = error ? [...transformed] : modules;
      const served: Map<string, string> = new Map();
      for (const file of files) if (compiled.has(file)) served.set(file, compiled.get(file)!);
      return served;
    },
    manifest: () => (error ? null : manifestOf(root)),
    reports: () => reports,
    hide(files) {
      for (const file of files) hidden.add(file);
    },
    // Rollup's watcher (chokidar) adds the files of a build some time after it ends.
    async ready() {
      before = builds;
      reported.clear();
    },
    // A save the watcher does not report: a file it does not watch yet as a build ends, or one
    // created as Rollup adds the project's directories to its watcher again after a build,
    // which it takes as there from the start (Rollup's own gap: see dependencies.test.ts). The
    // files are saved again (touched) every 250 ms until it reports one or a build starts; 5 s
    // for a file tactiql does not have watched, which stays unseen.
    async after(files) {
      const paths = files.flatMap((file) => [join(root, file), dirname(join(root, file))]);
      for (
        let round = 0;
        round < 20 && !files.some((file) => reported.has(file)) && !(await starts(before, 250));
        round++
      )
        touch(paths);
    },
    async close() {
      await watcher.close();
    },
  };
}

async function esbuildLive(root: string): Promise<Live> {
  const compiled = new Map<string, string>();
  let loaded = new Set<string>();
  let state: { modules: string[] } | { error: unknown; file?: string } = { modules: [] };
  const plugin = tactiqlEsbuild();
  const setup = plugin.setup.bind(plugin);
  // What tactiql's `onLoad` hands esbuild is what it compiled.
  plugin.setup = (build) =>
    setup(
      new Proxy(build, {
        get(target, key) {
          if (key !== 'onLoad') return Reflect.get(target, key);
          return (
            options: esbuild.OnLoadOptions,
            callback: (args: esbuild.OnLoadArgs) => Promise<esbuild.OnLoadResult | null | undefined>,
          ) =>
            target.onLoad(options, async (args) => {
              const result = await callback(args);
              if (args.path.startsWith(`${root}/`) && !args.path.includes('/node_modules/')) {
                const file = relative(root, args.path);
                loaded.add(file);
                if (result?.errors?.length)
                  compiled.set(file, errorText(result.errors.map((error) => error.text).join('\n')));
                // unplugin appends the source map to the code.
                else
                  compiled.set(
                    file,
                    result?.contents !== undefined
                      ? String(result.contents).replace(/\n\/\/# sourceMappingURL=\S+$/, '')
                      : readFileSync(args.path, 'utf8'),
                  );
              }
              return result;
            });
        },
      }),
    );
  const context = await esbuild.context({
    absWorkingDir: root,
    entryPoints: ['src/main.tsx'],
    bundle: true,
    write: false,
    metafile: true,
    format: 'esm',
    jsx: 'automatic',
    packages: 'external',
    resolveExtensions: EXTENSIONS.filter((extension) => extension !== '.d.ts'),
    logLevel: 'silent',
    plugins: [plugin],
  });
  const build = async () => {
    loaded = new Set();
    try {
      const result = await context.rebuild();
      state = { modules: Object.keys(result.metafile!.inputs) };
    } catch (error) {
      const first = (error as esbuild.BuildFailure).errors?.find((message) => /TACTIQL\d{4}/.test(message.text));
      state = { error: first ? first.text : error, file: first?.location?.file && join(root, first.location.file) };
    }
  };
  await build();
  return {
    async served() {
      // After an error, what it compiled (an error of tactiql's included, by the module it compiled).
      if ('error' in state)
        return new Map([...loaded].flatMap((file) => (compiled.has(file) ? [[file, compiled.get(file)!]] : [])));
      const served: Map<string, string> = new Map();
      for (const file of state.modules) if (compiled.has(file)) served.set(file, compiled.get(file)!);
      return served;
    },
    manifest: () => ('error' in state ? null : manifestOf(root)),
    after: build,
    async close() {
      await context.dispose();
    },
  };
}

/** What webpack knows of a module it built: the output, and what makes it build the module again. */
interface Built {
  output: string;
  /** The module's file and the files its loader added (`addDependency`), with their stamps then. */
  stamps: Map<string, string | undefined>;
  cacheable: boolean;
}

/**
 * Webpack and Rspack in watch mode, as tactiql meets them: neither asks the session which
 * modules an edit affects. A build hands the plugin the files the watcher saw change
 * (`watchChange`), runs `watchRun` and `buildStart`, then builds a module again only when it
 * is new to the build, its loader marked it not cacheable, or its file or a file its loader
 * added as a dependency changed; every other module is served from the cache as it was.
 * Which modules the build reaches, and in what order, esbuild resolves; tactiql's transform
 * runs through the context a webpack loader gives it.
 */
async function webpackLive(root: string): Promise<Live> {
  const plugin = tactiql.raw({ root }, { framework: 'webpack' }) as unknown as {
    buildStart(this: object): Promise<void>;
    watchChange(id: string, change: { event: 'create' | 'update' | 'delete' }): void;
    transform: { handler(this: object, code: string, id: string): { code: string } | undefined };
    webpack(compiler: object): void;
  };
  const taps = new Map<string, () => void>();
  const hook = (name: string) => ({ tap: (_: string, fn: () => void) => void taps.set(name, fn) });
  plugin.webpack({
    context: root,
    watchMode: true,
    options: { mode: 'development' },
    hooks: {
      afterEmit: hook('afterEmit'),
      done: hook('done'),
      watchRun: hook('watchRun'),
      watchClose: hook('watchClose'),
    },
  });
  const stampOf = (file: string) => {
    try {
      const stat = statSync(file);
      return `${stat.mtimeMs}:${stat.size}`;
    } catch {
      return undefined;
    }
  };
  const cache = new Map<string, Built>();
  /** What each module of the last build was served as, in the build's order. */
  let served = new Map<string, string>();
  let failed = false;
  /** The files webpack watches: those of the modules and their dependencies, with their stamps at the last build. */
  let watched = new Map<string, string | undefined>();
  const compile = (file: string, code: string): Built => {
    const stamps = new Map<string, string | undefined>([[file, stampOf(file)]]);
    let cacheable = true;
    const context = {
      addWatchFile: (dependency: string) => void stamps.set(dependency, stampOf(dependency)),
      getNativeBuildContext: () => ({
        framework: 'webpack',
        loaderContext: { cacheable: (flag: boolean) => void (cacheable = flag) },
      }),
      error: (error: unknown) => {
        throw error;
      },
      warn() {},
    };
    try {
      return { output: plugin.transform.handler.call(context, code, file)?.code ?? code, stamps, cacheable };
    } catch (thrown) {
      // A loader that fails is built again at the next build.
      return { output: errorText(thrown), stamps, cacheable: false };
    }
  };
  const loader: esbuild.Plugin = {
    name: 'webpack-model',
    setup(build) {
      build.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, (args) => {
        if (!args.path.startsWith(`${root}/`) || args.path.includes('/node_modules/')) return undefined;
        const file = relative(root, args.path);
        const code = readFileSync(args.path, 'utf8');
        let built = cache.get(args.path);
        const changed =
          !built || !built.cacheable || [...built.stamps].some(([dependency, stamp]) => stampOf(dependency) !== stamp);
        if (changed) {
          built = compile(args.path, code);
          cache.set(args.path, built);
        }
        served.set(file, built!.output);
        if (/^(ERROR|THROWS)/.test(built!.output)) failed = true;
        // esbuild bundles the source: only what tactiql served is compared.
        return { contents: code, loader: args.path.endsWith('x') ? 'tsx' : 'ts' };
      });
    },
  };
  const context = await esbuild.context({
    absWorkingDir: root,
    entryPoints: ['src/main.tsx'],
    bundle: true,
    write: false,
    format: 'esm',
    jsx: 'automatic',
    packages: 'external',
    resolveExtensions: EXTENSIONS.filter((extension) => extension !== '.d.ts'),
    logLevel: 'silent',
    plugins: [loader],
  });
  let resolves = true;
  const build = async () => {
    // The watcher reports the files it watches that changed (`modifiedFiles`, `removedFiles`).
    for (const [file, stamp] of watched) {
      const now = stampOf(file);
      if (now !== stamp) plugin.watchChange(file, { event: now === undefined ? 'delete' : 'update' });
    }
    taps.get('watchRun')?.();
    await plugin.buildStart.call({ addWatchFile() {} });
    served = new Map();
    failed = false;
    try {
      await context.rebuild();
      resolves = true;
    } catch {
      // An import that resolves nowhere: webpack's build fails, and emits nothing.
      resolves = false;
    }
    watched = new Map(
      [...served.keys()].flatMap((file) =>
        [...cache.get(join(root, file))!.stamps.keys()].map((dependency) => [dependency, stampOf(dependency)] as const),
      ),
    );
    if (resolves && !failed) taps.get('afterEmit')?.();
  };
  await build();
  return {
    async served() {
      return served;
    },
    manifest: () => (resolves && !failed ? manifestOf(root) : null),
    after: build,
    async close() {
      await context.dispose();
      taps.get('watchClose')?.();
    },
  };
}

const tools: Record<Exclude<Tool, 'vite'>, (root: string) => Promise<Live>> = {
  rollup: rollupLive,
  esbuild: esbuildLive,
  webpack: webpackLive,
};

// Each scenario runs once on each tool, on the backend `backendFor` gives it: the three tools
// share one per scenario (and so its cold builds), the Vite dev server (vite-plugin's
// served.test.ts) takes the other.
describe.each(Object.keys(tools) as (keyof typeof tools)[])('what a watching bundler serves: %s', (tool) => {
  it.each(
    scenarios
      .filter((scenario) => !scenario.tools || scenario.tools.includes(tool))
      .map((scenario) => [scenario.name, backendFor(scenario, tool), scenario] as const),
  )(
    '%s, on %s',
    // At most 13 s each, three runs of the file on a busy machine (load 6 to 22).
    { timeout: compileLimit(13) },
    async (_, backend, scenario) => {
      const root = makeProject(join(`${tool}-${backend}`, scenario.name.replace(/\W+/g, '-')), backend);
      const live = await tools[tool](root);
      try {
        expect(await play(scenario, root, live, { serve: false, production: false })).toEqual([]);
      } finally {
        await live.close();
      }
    },
  );
});
