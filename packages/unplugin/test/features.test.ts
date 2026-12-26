/**
 * The runtime's features reach a production bundle where the code uses them, and only there: the
 * compiler installs a feature with a call above the operations that need it (see features.ts of the
 * runtime), which every bundler keeps although the runtime says it has no side effects, while a
 * module without those operations leaves the feature out. Each bundler builds a module with a feed,
 * one with a mutation, one with a query alone and one whose client has a normalized cache
 * (`normalizedCache()`, the one feature the app installs itself), minified for production, with the
 * runtime bundled as an app has it.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { rolldown } from 'rolldown';
import { rollup } from 'rollup';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import tactiqlEsbuild from '../src/esbuild.ts';
import tactiqlRolldown from '../src/rolldown.ts';
import tactiqlRollup from '../src/rollup.ts';
import tactiqlWebpack from '../src/webpack.ts';
import { linkRuntime } from '../../compiler/test/projectRuntime.ts';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-features-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A sentence only the feeds have (pages.ts): in a bundle, the feeds are in it. */
const FEEDS = 'a feed pages one way for now';
/** A sentence only the store of mutations has (the refetch rule): in a bundle, the store is in it. */
const MUTATIONS = 'refetch: [] names no type';
/** Graphcache, which only `@tactiql/runtime/graphcache` imports: outside the bundle, its import is in it. */
const GRAPHCACHE = '@urql/exchange-graphcache';
/** A sentence of the core every app has (bindings.ts). */
const CORE = 'refetch() takes what startQuery() or startPages() returned';

const FILES: Record<string, string> = {
  'tactiql.config.ts':
    "import { defineConfig } from '@tactiql/compiler';\nexport default defineConfig({ schema: 'schema.graphql', output: 'src/graphql.ts' });\n",
  'tsconfig.json': JSON.stringify({
    compilerOptions: {
      target: 'es2022',
      module: 'esnext',
      moduleResolution: 'bundler',
      strict: true,
      skipLibCheck: true,
      noEmit: true,
    },
    include: ['src'],
  }),
  // Functions, not components: the bundlers need no JSX, and the compiler compiles them the same.
  'src/query.ts':
    "import { startQuery } from './graphql';\nexport function viewerName() {\n  return startQuery().viewer.name;\n}\n",
  'src/mutation.ts':
    "import { startMutation } from './graphql';\nexport function toggle(id: string) {\n  return startMutation().toggleTodo({ id }).then((todo) => todo?.status);\n}\n",
  'src/normalized.ts':
    "import { fetchExchange } from '@urql/core';\nimport { normalizedCache } from '@tactiql/runtime/graphcache';\nexport { viewerName } from './query';\nexport const exchanges = [normalizedCache({}), fetchExchange];\n",
  'src/feed.ts':
    "import { startPages } from './graphql';\nexport function todoTexts() {\n  const feed = startPages(\n    (query, after: string | null = null) => query.todoPages({ first: 10, after }),\n    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),\n  );\n  return feed.pages.flatMap((page) => page.edges).map((edge) => edge.node.text);\n}\n",
};

function project(name: string): string {
  const root = join(scratch, name);
  mkdirSync(join(root, 'src'), { recursive: true });
  copyFileSync(
    join(here, '..', '..', 'vite-plugin', 'test', 'size-fixture', 'schema.graphql'),
    join(root, 'schema.graphql'),
  );
  for (const [file, text] of Object.entries(FILES)) writeFileSync(join(root, file), text);
  linkRuntime(root);
  return root;
}

/** Everything but the runtime and the project's own modules stays out of the bundle: only the runtime is looked at. */
const outside = (id: string) =>
  !id.startsWith('.') && !isAbsolute(id) && !id.startsWith('@tactiql/runtime') && !id.startsWith('\0');

type Bundle = (root: string, entry: string) => Promise<string>;

const BUNDLERS: Record<string, Bundle> = {
  async esbuild(root, entry) {
    const result = await esbuild.build({
      absWorkingDir: root,
      entryPoints: [`src/${entry}.ts`],
      bundle: true,
      format: 'esm',
      minify: true,
      write: false,
      define: { 'process.env.NODE_ENV': '"production"' },
      plugins: [
        {
          name: 'outside',
          setup: (build) =>
            build.onResolve({ filter: /.*/ }, (args) =>
              args.kind !== 'entry-point' && outside(args.path) ? { path: args.path, external: true } : undefined,
            ),
        },
        tactiqlEsbuild({ config: { schema: 'schema.graphql' } }),
      ],
      logLevel: 'silent',
    });
    return result.outputFiles[0]!.text;
  },
  async rolldown(root, entry) {
    const bundle = await rolldown({
      cwd: root,
      input: join(root, 'src', `${entry}.ts`),
      external: outside,
      transform: { define: { 'process.env.NODE_ENV': '"production"' } },
      // `'use client'` of the runtime's server modules, said of every bundle that includes them.
      onLog: () => {},
      plugins: [tactiqlRolldown({ root, config: { schema: 'schema.graphql' } })],
    });
    const { output } = await bundle.generate({ format: 'esm', minify: true });
    await bundle.close();
    return output[0].code;
  },
  async rollup(root, entry) {
    const bundle = await rollup({
      input: join(root, 'src', `${entry}.ts`),
      external: outside,
      // `'use client'` and the runtime's import cycles, said of every bundle.
      onwarn: () => {},
      plugins: [
        tactiqlRollup({ root, config: { schema: 'schema.graphql' } }),
        {
          // Rollup has no resolver of its own: the runtime's entries by Node's, the project's modules by their path.
          name: 'resolve',
          resolveId(id, importer) {
            if (id.startsWith('@tactiql/runtime'))
              return createRequire(importer ?? join(root, 'src', 'x.ts')).resolve(id);
            if (id.startsWith('.') && importer) return join(dirname(importer), id.endsWith('.js') ? id : `${id}.ts`);
            return null;
          },
          // Types stripped and NODE_ENV replaced, as an app's Rollup config does with its plugins.
          transform(code, id) {
            const stripped = id.endsWith('.ts')
              ? esbuild.transformSync(code, { loader: 'ts', format: 'esm' }).code
              : code;
            return stripped.replaceAll('process.env.NODE_ENV', '"production"');
          },
        },
      ],
    });
    const { output } = await bundle.generate({ format: 'esm' });
    await bundle.close();
    return output[0].code;
  },
  async webpack(root, entry) {
    const webpack = require('webpack');
    const compiler = webpack({
      context: root,
      mode: 'production',
      devtool: false,
      entry: `./src/${entry}.ts`,
      output: { path: join(root, 'dist', entry), filename: 'main.js', library: { type: 'module' } },
      experiments: { outputModule: true },
      resolve: { extensions: ['.ts', '.js'] },
      externalsType: 'module',
      externals: [
        ({ request }: { request?: string }, callback: (error?: Error, result?: string) => void) =>
          request && outside(request) ? callback(undefined, request) : callback(),
      ],
      module: { rules: [{ test: /\.ts$/, loader: join(here, 'strip-types-loader.cjs') }] },
      plugins: [tactiqlWebpack({ config: { schema: 'schema.graphql' } })],
    });
    await new Promise<void>((resolve, reject) =>
      compiler.run((error: Error | null, stats?: { hasErrors(): boolean; toString(options: object): string }) => {
        if (error || stats?.hasErrors()) reject(error ?? new Error(stats!.toString({ all: false, errors: true })));
        else compiler.close(() => resolve());
      }),
    );
    return readFileSync(join(root, 'dist', entry, 'main.js'), 'utf8');
  },
};

describe('features in production bundles', () => {
  for (const [name, bundle] of Object.entries(BUNDLERS)) {
    it(
      `${name}: a module with a feed bundles the feeds, one with a mutation the store of mutations, a normalized cache Graphcache and the store, a module with none of them none`,
      async () => {
        const root = project(name);
        const feed = await bundle(root, 'feed');
        const mutation = await bundle(root, 'mutation');
        const query = await bundle(root, 'query');
        const normalized = await bundle(root, 'normalized');
        expect(normalized).toContain(GRAPHCACHE);
        expect(normalized).toContain(MUTATIONS);
        expect(normalized).not.toContain(FEEDS);
        for (const without of [feed, mutation, query]) expect(without).not.toContain(GRAPHCACHE);
        expect(feed).toContain(CORE);
        expect(feed).toContain(FEEDS);
        expect(feed).not.toContain(MUTATIONS);
        expect(mutation).toContain(MUTATIONS);
        expect(mutation).not.toContain(FEEDS);
        expect(query).toContain(CORE);
        expect(query).not.toContain(FEEDS);
        expect(query).not.toContain(MUTATIONS);
      },
      compileLimit(3),
    );
  }
});
