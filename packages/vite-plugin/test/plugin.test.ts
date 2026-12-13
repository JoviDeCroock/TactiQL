import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BuildSession, type BuildOptions } from '@tactiql/compiler';
import { build, type InlineConfig } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';
import tactiql, { type TactiqlPluginOptions } from '../src/index.ts';
import { linkRuntime } from '../../compiler/test/projectRuntime.ts';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-vite-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A copy of the project the bundler plugins are tested with. */
function project(name: string): string {
  const root = join(scratch, name);
  cpSync(join(here, '..', '..', 'unplugin', 'test', 'fixture'), root, { recursive: true });
  linkRuntime(root);
  return root;
}

async function bundle(root: string, plugin: TactiqlPluginOptions, options: { mode?: string; ssr?: boolean } = {}): Promise<string> {
  const previous = process.env.NODE_ENV;
  const config: InlineConfig = {
    root,
    configFile: false,
    logLevel: 'silent',
    mode: options.mode ?? 'production',
    plugins: [tactiql(plugin)],
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      ...(options.ssr ? { ssr: 'src/app.ts' } : { lib: { entry: 'src/app.ts', formats: ['es'], fileName: 'app' } }),
      rollupOptions: { external: [/^@tactiql\/runtime/] },
    },
  };
  // Vite's production mode is NODE_ENV's, which vitest sets to "test".
  process.env.NODE_ENV = config.mode;
  try {
    await build(config);
  } finally {
    process.env.NODE_ENV = previous;
  }
  const [output] = readdirSync(join(root, 'dist')).filter((file) => /^app\.m?js$/.test(file));
  return readFileSync(join(root, 'dist', output!), 'utf8');
}

describe('vite plugin', () => {
  it('puts a manifest configured under public/ into the output of a clean build, client and SSR', async () => {
    for (const ssr of [false, true]) {
      const root = project(`public-${ssr ? 'ssr' : 'client'}`);
      await bundle(root, { config: { schema: 'schema.graphql', persisted: { manifest: 'public/operations.json' } } }, { ssr });
      const manifest = JSON.parse(readFileSync(join(root, 'dist', 'operations.json'), 'utf8'));
      expect(Object.values(manifest).map((document) => /^query \w+/.exec(document as string)![0]).sort()).toEqual([
        'query app_todoLinesQuery',
        'query app_viewerNameQuery',
      ]);
      // Emitted into the output, not written into public/ (where the next build would copy a stale one from).
      expect(readdirSync(join(root, 'public'))).toEqual(['robots.txt']);
    }
  });

  it('emits a manifest inside the output directory, and writes one elsewhere to its path', async () => {
    const inside = project('inside');
    await bundle(inside, { config: { schema: 'schema.graphql', persisted: { manifest: 'dist/persisted/operations.json' } } });
    expect(existsSync(join(inside, 'dist', 'persisted', 'operations.json'))).toBe(true);
    const outside = project('outside');
    await bundle(outside, { config: { schema: 'schema.graphql', persisted: { manifest: 'server/operations.json' } } });
    expect(existsSync(join(outside, 'server', 'operations.json'))).toBe(true);
  });

  it("strips documents with stripDocuments: 'production' in production builds only, SSR ones included; with true in every build", async () => {
    const root = project('strip');
    const strip = (stripDocuments: boolean | 'production') => ({ config: { schema: 'schema.graphql', persisted: { stripDocuments } } });
    const documents = (code: string) => code.includes('"document"') || code.includes('document:');
    expect(documents(await bundle(root, strip('production'), { mode: 'production' }))).toBe(false);
    expect(documents(await bundle(root, strip('production'), { mode: 'production', ssr: true }))).toBe(false);
    expect(documents(await bundle(root, strip('production'), { mode: 'development' }))).toBe(true);
    expect(documents(await bundle(root, strip('production'), { mode: 'development', ssr: true }))).toBe(true);
    expect(documents(await bundle(root, strip(true), { mode: 'development', ssr: true }))).toBe(false);
    expect(documents(await bundle(root, strip(false), { mode: 'production' }))).toBe(true);
  });

  it('fails the build with the diagnostic and its code frame', async () => {
    const root = project('errors');
    const config: InlineConfig = {
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [tactiql({ config: { schema: 'schema.graphql' } })],
      build: { write: false, lib: { entry: 'src/broken.ts', formats: ['es'], fileName: 'broken' }, rollupOptions: { external: [/^@tactiql\/runtime/] } },
    };
    type Failure = Error & { frame?: string; loc?: object; errors?: Failure[] };
    // Rolldown-based Vite reports the errors of a build together.
    const failure = await build(config).then(() => undefined, (error: Failure) => error);
    const error = failure?.errors?.[0] ?? failure;
    expect(error?.message).toContain('TACTIQL1003: Arguments of "todos" must be an object literal');
    expect(error?.frame).toContain('5 |   return query.todos(args).map((todo) => todo.text);\n  |                      ^^^^\nhelp: Write the arguments');
    expect(error?.loc).toEqual({ file: join(root, 'src', 'broken.ts'), line: 5, column: 21 });
  });
});

describe('the cache key of a module', () => {
  const config = { schema: 'schema.graphql', persisted: { stripDocuments: 'production' as const } };
  async function session(root: string, options: BuildOptions = { config }, mode = { serve: true, production: false }) {
    const session = new BuildSession(options);
    await session.start(root, mode);
    return session;
  }
  const source = (root: string, file: string) => [join(root, 'src', file), readFileSync(join(root, 'src', file), 'utf8')] as const;

  it('is a digest of the compiled output: it changes with the modules the output depends on', async () => {
    const root = project('key');
    const build = await session(root);
    try {
      const [app, code] = source(root, 'app.ts');
      const key = build.cacheKey(app, code);
      expect(key).toMatch(/^tactiql:verify::[0-9a-f]{64}$/);
      // A module tactiql leaves as it is adds nothing; one with an error is not cached.
      expect(build.cacheKey(...source(root, 'todo.ts'))).toBeUndefined();
      expect(build.cacheKey(join(root, 'src', 'graphql.ts'), readFileSync(join(root, 'src', 'graphql.ts'), 'utf8'))).toBeUndefined();
      expect(build.cacheKey(...source(root, 'broken.ts'))).toBe(false);
      expect(build.cacheKey(app, code)).toBe(key);

      // The fragment the query spreads reads another field: the query's text changes, not app.ts.
      const [todo, text] = source(root, 'todo.ts');
      writeFileSync(todo, text.replace('todo.text', '`${todo.done} ${todo.text}`'));
      build.changed([{ file: todo, event: 'update' }]);
      expect(build.cacheKey(app, code)).not.toBe(key);
    } finally {
      build.close();
    }
  });

  it('compiles a module once for the key and the transform that follows', async () => {
    const root = project('key-once');
    const build = await session(root);
    try {
      let compiled = 0;
      const compiler = build.compiler!;
      const transform = compiler.transform.bind(compiler);
      compiler.transform = (...args) => (compiled++, transform(...args));
      const [app, code] = source(root, 'app.ts');
      build.cacheKey(app, code);
      const result = build.transform(app, code);
      expect(compiled).toBe(1);
      expect(result?.code).toContain('$tactiql_app_todoLinesQuery');
      // The next load compiles again: something else may have changed since.
      build.transform(app, code);
      expect(compiled).toBe(2);
      // A key for other text is not the transform's.
      build.cacheKey(app, code);
      build.transform(app, `${code}\n`);
      expect(compiled).toBe(4);
    } finally {
      build.close();
    }
  });

  it('differs with the options that change the output: the development check, stripped documents', async () => {
    const root = project('key-options');
    const [app, code] = source(root, 'app.ts');
    const keys: unknown[] = [];
    for (const [options, mode] of [
      [{ config }, { serve: true, production: false }],
      [{ config, verify: false }, { serve: true, production: false }],
      [{ config, verify: false }, { serve: false, production: true }],
    ] as const) {
      const build = await session(root, options, mode);
      keys.push(build.cacheKey(app, code));
      build.close();
    }
    expect(keys[0]).toMatch(/^tactiql:verify::/);
    expect(keys[1]).toMatch(/^tactiql:::/);
    expect(keys[2]).toMatch(/^tactiql::strip:/);
    expect(new Set(keys).size).toBe(3);
  });
});

describe('a test module', () => {
  it('compiles the query only tests start, and leaves it out of the manifest', async () => {
    const root = project('tests');
    mkdirSync(join(root, 'src', '__tests__'));
    const test = join(root, 'src', '__tests__', 'app.test.ts');
    // Its own query, of a field the app does not read.
    writeFileSync(test, [
      "import { startQuery } from '../graphql';",
      'export function doneOf() {',
      '  return startQuery().todos({ limit: 1 }).map((todo) => todo.done);',
      '}',
      '',
    ].join('\n'));
    const session = new BuildSession({ config: { schema: 'schema.graphql', persisted: { manifest: 'operations.json' } } });
    await session.start(root, { serve: true, production: false });
    try {
      const app = join(root, 'src', 'app.ts');
      const appResult = session.transform(app, readFileSync(app, 'utf8'))!;
      const testResult = session.transform(test, readFileSync(test, 'utf8'))!;
      expect(testResult.errors).toEqual([]);
      const own = testResult.operations.find((operation) => operation.test)!;
      expect(own.document).toContain('done');
      expect(appResult.operations.map((operation) => operation.document).join('\n')).not.toContain('done');
      expect(testResult.code).toContain(own.id);
      const manifest = JSON.parse(session.manifest());
      expect(Object.keys(manifest)).not.toContain(own.id);
      expect(Object.keys(manifest).sort()).toEqual(appResult.operations.map((operation) => operation.id).sort());
    } finally {
      session.close();
    }
  });
});
