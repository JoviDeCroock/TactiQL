/**
 * Rollup's watch mode and esbuild's `rebuild()` against a cold build: after each edit of
 * each scenario (the Vite plugin's `served.ts`), every module of the bundle is what a new
 * session compiles it to, and the manifest on disk is the one a cold build writes.
 */
import { existsSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import * as esbuild from 'esbuild';
import { watch as rollupWatch, type Plugin as RollupPlugin } from 'rollup';
import { afterAll, describe, expect, it } from 'vitest';
import type { BackendName } from '@nogql/compiler';
import nogqlEsbuild from '../src/esbuild.ts';
import nogqlRollup from '../src/rollup.ts';
import { errorText, makeProject, play, scenarios, scratch, type Live, type Tool } from '../../vite-plugin/test/served.ts';
import { rollupWatch as rollupPolling } from '../../vite-plugin/test/watching.ts';

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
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
      const candidates = [...EXTENSIONS.filter((extension) => extension !== '.d.ts').map((extension) => base + extension), ...['.ts', '.tsx', '.js'].map((extension) => join(base, `index${extension}`))];
      return candidates.find((file) => existsSync(file)) ?? null;
    },
    transform(code, id) {
      if (!/\.tsx?$/.test(id)) return null;
      const result = esbuild.transformSync(code, { loader: id.endsWith('.tsx') ? 'tsx' : 'ts', jsx: 'automatic', format: 'esm', sourcemap: true });
      return { code: result.code, map: result.map };
    },
  };
}

async function rollupLive(root: string): Promise<Live> {
  /** What nogql last compiled each module to: a module Rollup takes from its cache is served as it was. */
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
  // A module nogql reports an error for: the error is what is served of it (by the module
  // it compiled, not the file the diagnostic is in).
  const nogql = nogqlRollup({ root }) as RollupPlugin;
  const hook = nogql.transform as { handler: (this: unknown, code: string, id: string) => unknown } | ((this: unknown, code: string, id: string) => unknown);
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
  nogql.transform = (typeof hook === 'function' ? wrapped : { ...hook, handler: wrapped }) as RollupPlugin['transform'];
  const watcher = rollupWatch({
    input: join(root, 'src', 'main.tsx'),
    external: (id) => !id.startsWith('.') && !id.startsWith('/') && !id.startsWith('\0'),
    plugins: [nogql, record, typescript()],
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
  /** Whether a build starts within `ms`. */
  const starts = async (since: number, ms: number) => {
    const deadline = Date.now() + ms;
    while (builds === since && Date.now() < deadline) await sleep(100);
    return builds !== since;
  };
  let before = 0;
  return {
    async served() {
      if (building) return undefined;
      // After an error, what it compiled (an error of nogql's included).
      const files = error ? [...transformed] : modules;
      const served: Map<string, string> = new Map();
      for (const file of files) if (compiled.has(file)) served.set(file, compiled.get(file)!);
      return served;
    },
    manifest: () => (error ? null : manifestOf(root)),
    hide(files) {
      for (const file of files) hidden.add(file);
    },
    // Rollup's watcher (chokidar) adds the files of a build some time after it ends.
    async ready() {
      await sleep(1500);
      before = builds;
    },
    // Under load it can still miss a save made then: when no build starts, the files are
    // saved again (as a person would), once. A file nogql does not have watched stays unseen.
    async after(files) {
      if (!files.length || (await starts(before, 4000))) return;
      const now = new Date();
      for (const file of files) if (existsSync(join(root, file))) utimesSync(join(root, file), now, now);
      await starts(before, 4000);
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
  const plugin = nogqlEsbuild();
  const setup = plugin.setup.bind(plugin);
  // What nogql's `onLoad` hands esbuild is what it compiled.
  plugin.setup = (build) => setup(new Proxy(build, {
    get(target, key) {
      if (key !== 'onLoad') return Reflect.get(target, key);
      return (options: esbuild.OnLoadOptions, callback: (args: esbuild.OnLoadArgs) => Promise<esbuild.OnLoadResult | null | undefined>) =>
        target.onLoad(options, async (args) => {
          const result = await callback(args);
          if (args.path.startsWith(`${root}/`) && !args.path.includes('/node_modules/')) {
            const file = relative(root, args.path);
            loaded.add(file);
            if (result?.errors?.length) compiled.set(file, errorText(result.errors.map((error) => error.text).join('\n')));
            // unplugin appends the source map to the code.
            else compiled.set(file, result?.contents !== undefined ? String(result.contents).replace(/\n\/\/# sourceMappingURL=\S+$/, '') : readFileSync(args.path, 'utf8'));
          }
          return result;
        });
    },
  }));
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
      const first = (error as esbuild.BuildFailure).errors?.find((message) => /NOGQL\d{4}/.test(message.text));
      state = { error: first ? first.text : error, file: first?.location?.file && join(root, first.location.file) };
    }
  };
  await build();
  return {
    async served() {
      // After an error, what it compiled (an error of nogql's included, by the module it compiled).
      if ('error' in state) return new Map([...loaded].flatMap((file) => (compiled.has(file) ? [[file, compiled.get(file)!]] : [])));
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

const tools: Record<Exclude<Tool, 'vite'>, (root: string) => Promise<Live>> = { rollup: rollupLive, esbuild: esbuildLive };

describe.each<BackendName>(['typescript', 'tsrs'])('what a watching bundler serves, on %s', (backend) => {
  describe.each(Object.keys(tools) as (keyof typeof tools)[])('%s', (tool) => {
    it.each(scenarios.filter((scenario) => !scenario.tools || scenario.tools.includes(tool)).map((scenario) => [scenario.name, scenario] as const))(
      '%s',
      { timeout: 240_000 },
      async (_, scenario) => {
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
});

