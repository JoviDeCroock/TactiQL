/**
 * The operations snapshot in watch mode, with the bundlers other than Vite: Rollup's watch
 * mode writes it after each build, webpack and Rspack in watch mode after each emit,
 * esbuild on a context's rebuilds; a file that would be the same is not written again, and
 * the write starts no build (no watcher loop). A one-off build writes none.
 */
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { rollup, watch as rollupWatch, type Plugin as RollupPlugin } from 'rollup';
import { afterAll, describe, expect, it } from 'vitest';
import nogqlEsbuild from '../src/esbuild.ts';
import { nogql } from '../src/index.ts';
import nogqlRollup from '../src/rollup.ts';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'nogql-snapshot-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const SNAPSHOT = 'nogql.operations.graphql';
const config = { schema: 'schema.graphql', snapshot: true };
const entries = ['name', 'contact', 'card', 'settings'];

function project(name: string): string {
  const root = join(scratch, name);
  cpSync(join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture'), root, { recursive: true });
  return root;
}

function edit(root: string, file: string, from: string, to: string): void {
  const path = join(root, file);
  const text = readFileSync(path, 'utf8');
  expect(text).toContain(from);
  writeFileSync(path, text.replace(from, to));
}

const snapshot = (root: string) => (existsSync(join(root, SNAPSHOT)) ? readFileSync(join(root, SNAPSHOT), 'utf8') : undefined);
const written = (root: string) => statSync(join(root, SNAPSHOT)).mtimeMs;

/** Rollup reads neither TypeScript nor imports without extensions. */
const typescript: RollupPlugin = {
  name: 'typescript',
  resolveId(source, importer) {
    if (importer && source.startsWith('.')) return join(dirname(importer), `${source}.ts`);
    return null;
  },
  transform(code, id) {
    if (!id.endsWith('.ts')) return null;
    const result = esbuild.transformSync(code, { loader: 'ts', format: 'esm', sourcemap: true });
    return { code: result.code, map: result.map };
  },
};
const external = (id: string) => !id.startsWith('.') && !id.startsWith('/') && !id.startsWith('\0');

describe('the operations snapshot in watch mode', { timeout: 180_000 }, () => {
  it("esbuild: a context's rebuilds write it when it changes, and only then", async () => {
    const root = project('esbuild');
    const context = await esbuild.context({
      absWorkingDir: root,
      entryPoints: entries.map((name) => `src/${name}.ts`),
      bundle: true,
      format: 'esm',
      outdir: 'dist',
      write: false,
      packages: 'external',
      plugins: [nogqlEsbuild({ config })],
      logLevel: 'silent',
    });
    try {
      // The first build may be a one-off: nothing written.
      await context.rebuild();
      expect(snapshot(root)).toBeUndefined();
      await context.rebuild();
      expect(snapshot(root)).toContain('# queries_viewerQuery · query');
      const first = written(root);
      await context.rebuild();
      expect(written(root)).toBe(first);
      edit(root, 'src/contact.ts', 'return user?.name;', 'return user?.email;');
      await context.rebuild();
      expect(snapshot(root)).toContain('    #@ read at src/contact.ts › viewerContact\n    email\n');
    } finally {
      await context.dispose();
    }
  });

  it('Rollup watch mode: written after the build, and the write starts no other build', async () => {
    const root = project('rollup');
    // What the watcher follows, as the build ends.
    let watched: string[] = [];
    const watching: RollupPlugin = {
      name: 'watching',
      generateBundle() {
        watched = this.getWatchFiles();
      },
    };
    const watcher = rollupWatch({
      input: Object.fromEntries(entries.map((name) => [name, join(root, 'src', `${name}.ts`)])),
      external,
      plugins: [nogqlRollup({ root, config }), typescript, watching],
      output: { dir: join(root, 'dist'), format: 'esm' },
    });
    const events: string[] = [];
    let failure: unknown;
    const ended = new Promise<void>((resolve) => {
      watcher.on('event', (event) => {
        events.push(event.code);
        if (event.code === 'ERROR') failure = event.error;
        if ('result' in event && event.result) void event.result.close();
        if (event.code === 'END' || event.code === 'ERROR') resolve();
      });
    });
    try {
      await ended;
      expect(failure).toBeUndefined();
      expect(snapshot(root)).toContain('# queries_viewerQuery · query');
      // A build the write started would have begun by now (Rollup's watcher waits 0ms after a change by default,
      // chokidar a little more): one build only.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect(events.filter((code) => code === 'START')).toEqual(['START']);
    } finally {
      await watcher.close();
    }
  });

  for (const framework of ['webpack', 'rspack'] as const) {
    it(`${framework}: written after each emit in watch mode, never in a one-off build`, async () => {
      for (const watchMode of [false, true]) {
        const root = project(`${framework}-${watchMode}`);
        const plugin = nogql.raw({ config }, { framework }) as unknown as { buildStart(this: object): Promise<void> } & Record<typeof framework, (compiler: object) => void>;
        const taps = new Map<string, () => void>();
        const hook = (name: string) => ({ tap: (_: string, fn: () => void) => void taps.set(name, fn) });
        plugin[framework]({ context: root, watchMode, options: { mode: 'development' }, hooks: { afterEmit: hook('afterEmit'), done: hook('done'), watchClose: hook('watchClose') } });
        await plugin.buildStart.call({ addWatchFile() {} });
        try {
          taps.get('afterEmit')!();
          expect(snapshot(root) !== undefined, `watchMode: ${watchMode}`).toBe(watchMode);
          if (!watchMode) continue;
          const first = written(root);
          taps.get('afterEmit')!();
          expect(written(root)).toBe(first);
        } finally {
          taps.get(watchMode ? 'watchClose' : 'done')!();
        }
      }
    });
  }

  it('a Rollup build writes none', async () => {
    const root = project('rollup-build');
    const bundle = await rollup({ input: join(root, 'src', 'queries.ts'), external, plugins: [nogqlRollup({ root, config }), typescript] });
    await bundle.generate({ format: 'esm' });
    await bundle.close();
    expect(snapshot(root)).toBeUndefined();
  });
});
