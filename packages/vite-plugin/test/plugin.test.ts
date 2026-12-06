import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type InlineConfig } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';
import nogql, { type NogqlPluginOptions } from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'nogql-vite-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A copy of the project the bundler plugins are tested with. */
function project(name: string): string {
  const root = join(scratch, name);
  cpSync(join(here, '..', '..', 'unplugin', 'test', 'fixture'), root, { recursive: true });
  return root;
}

async function bundle(root: string, plugin: NogqlPluginOptions, options: { mode?: string; ssr?: boolean } = {}): Promise<string> {
  const previous = process.env.NODE_ENV;
  const config: InlineConfig = {
    root,
    configFile: false,
    logLevel: 'silent',
    mode: options.mode ?? 'production',
    plugins: [nogql(plugin)],
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      ...(options.ssr ? { ssr: 'src/app.ts' } : { lib: { entry: 'src/app.ts', formats: ['es'], fileName: 'app' } }),
      rollupOptions: { external: [/^@nogql\/runtime/] },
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
      plugins: [nogql({ config: { schema: 'schema.graphql' } })],
      build: { write: false, lib: { entry: 'src/broken.ts', formats: ['es'], fileName: 'broken' }, rollupOptions: { external: [/^@nogql\/runtime/] } },
    };
    type Failure = Error & { frame?: string; loc?: object; errors?: Failure[] };
    // Rolldown-based Vite reports the errors of a build together.
    const failure = await build(config).then(() => undefined, (error: Failure) => error);
    const error = failure?.errors?.[0] ?? failure;
    expect(error?.message).toContain('NOGQL1003: Arguments of "todos" must be written as an object literal');
    expect(error?.frame).toContain('5 |   return query.todos(args).map((todo) => todo.text);\n  |                      ^^^^\nhelp: Write the arguments');
    expect(error?.loc).toEqual({ file: join(root, 'src', 'broken.ts'), line: 5, column: 21 });
  });
});
