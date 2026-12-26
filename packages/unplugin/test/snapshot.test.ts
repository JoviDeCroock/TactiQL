/**
 * The operations snapshot in watch mode, with the bundlers other than Vite: Rollup's watch
 * mode writes it after each build, webpack and Rspack in watch mode after each emit,
 * esbuild on a context's rebuilds, each time in steps once the build settles, and whole when
 * the watch ends first; a file that would be the same is not written again, and the write
 * starts no build (no watcher loop). A one-off build writes none, and says once which
 * operations were renamed since the committed one. The tests wait for the file by what it
 * holds, and for each write by its end (`scheduleSnapshot`'s `written`), never for a time.
 */
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { rollup, watch as rollupWatch, type Plugin as RollupPlugin } from 'rollup';
import { afterAll, beforeEach, describe, expect, it, onTestFailed, vi } from 'vitest';
import { BuildSession } from '@tactiql/compiler';
import { compileLimit, lookUntil } from '../../../vitest.shared.ts';
import tactiqlEsbuild from '../src/esbuild.ts';
import { tactiql } from '../src/index.ts';
import tactiqlRollup from '../src/rollup.ts';
import { rollupWatch as rollupPolling, touch } from '../../vite-plugin/test/watching.ts';
import { linkRuntime } from '../../compiler/test/projectRuntime.ts';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-snapshot-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const SNAPSHOT = 'tactiql.operations.graphql';
const config = { schema: 'schema.graphql', snapshot: true };
const entries = ['name', 'contact', 'card', 'settings'];

function project(name: string): string {
  const root = join(scratch, name);
  cpSync(join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture'), root, { recursive: true });
  linkRuntime(root);
  return root;
}

function edit(root: string, file: string, from: string, to: string): void {
  const path = join(root, file);
  const text = readFileSync(path, 'utf8');
  expect(text).toContain(from);
  writeFileSync(path, text.replace(from, to));
}

const snapshot = (root: string) =>
  existsSync(join(root, SNAPSHOT)) ? readFileSync(join(root, SNAPSHOT), 'utf8') : undefined;
const written = (root: string) => statSync(join(root, SNAPSHOT)).mtimeMs;

/** How many writes of the snapshot the plugin scheduled, and what each that ran said: whether it changed the file. */
let scheduled = 0;
const writes: boolean[] = [];
const schedule = BuildSession.prototype.scheduleSnapshot;
BuildSession.prototype.scheduleSnapshot = function (
  this: BuildSession,
  delay?: number,
  written?: (wrote: boolean) => void,
) {
  scheduled++;
  return schedule.call(this, delay, (wrote) => {
    writes.push(wrote);
    written?.(wrote);
  });
};
afterAll(() => {
  BuildSession.prototype.scheduleSnapshot = schedule;
});
beforeEach(() => {
  scheduled = 0;
  writes.length = 0;
});

/** Whether a condition holds within `timeout` ms and `timeout / 25` looks, looked at every 25 ms (lookUntil's rule). */
async function eventually(condition: () => boolean, timeout = 60_000): Promise<boolean> {
  return lookUntil(condition, (held) => held, { timeout, every: 25 });
}

/** Waits for the `count`th write of the snapshot to run: what it said, whether it changed the file. */
async function wrote(count: number): Promise<boolean | undefined> {
  await eventually(() => writes.length >= count);
  return writes[count - 1];
}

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

describe('the operations snapshot in watch mode', { timeout: compileLimit(1) }, () => {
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
      plugins: [tactiqlEsbuild({ config })],
      logLevel: 'silent',
    });
    let disposed = false;
    try {
      // The first build may be a one-off: nothing written.
      await context.rebuild();
      expect(scheduled).toBe(0);
      expect(snapshot(root)).toBeUndefined();
      await context.rebuild();
      expect(await wrote(1)).toBe(true);
      expect(snapshot(root)).toContain('# queries_viewerQuery · query');
      const first = written(root);
      await context.rebuild();
      expect(await wrote(2)).toBe(false);
      expect(written(root)).toBe(first);
      edit(root, 'src/contact.ts', 'return user?.name;', 'return user?.email;');
      await context.rebuild();
      expect(
        await eventually(
          () => snapshot(root)?.includes('    #@ read at src/contact.ts › viewerContact\n    email\n') ?? false,
        ),
      ).toBe(true);
      // The context ends right after a rebuild, within the write's delay: the write is made as it ends, whole (a
      // session closed with the write pending would drop it, and this one would never end).
      edit(root, 'src/contact.ts', 'return user?.email;', 'return user?.name;');
      await context.rebuild();
      expect(writes).toHaveLength(3);
      disposed = true;
      await context.dispose();
      expect(await wrote(4)).toBe(true);
      expect(snapshot(root)).toContain(
        '    #@ read at src/contact.ts › viewerContact, src/name.ts › viewerName\n    name\n',
      );
    } finally {
      if (!disposed) await context.dispose();
    }
  });

  it('Rollup watch mode: written after the build, and the watcher reports no write of it', async () => {
    const root = project('rollup');
    const file = join(root, SNAPSHOT);
    // What the watcher follows, as each build ends.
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
      plugins: [tactiqlRollup({ root, config }), typescript, watching],
      output: { dir: join(root, 'dist'), format: 'esm' },
      // Polling (see watching.ts): what it reports does not wait on the machine's file events.
      watch: rollupPolling,
    });
    /** The files the watcher reported, in order, and the builds that ended. */
    const changes: string[] = [];
    let ends = 0;
    let failure: unknown;
    watcher.on('change', (id) => void changes.push(id));
    watcher.on('event', (event) => {
      if (event.code === 'ERROR') failure = event.error;
      if ('result' in event && event.result) void event.result.close();
      if (event.code === 'END' || event.code === 'ERROR') ends++;
    });
    // The test's own limit can end it inside a wait (each allows 60 s): it says which, and what came.
    let waiting: { what: string; since: number } | undefined;
    onTestFailed(() => {
      const wait = waiting
        ? `waiting ${Math.round(performance.now() - waiting.since)} ms for ${waiting.what}`
        : 'not waiting';
      console.log(
        `Rollup watch: ${wait}; builds ended ${ends}, failure ${String(failure)}, reported ${JSON.stringify(changes)}, snapshot ${snapshot(root) === undefined ? 'absent' : 'present'}`,
      );
    });
    const wait = async (what: string, condition: () => boolean) => {
      waiting = { what, since: performance.now() };
      const held = await eventually(condition);
      waiting = undefined;
      return held;
    };
    /** Waits for a build to end after `since` had. */
    const built = async (since: number) =>
      expect(await wait(`a build to end after ${since}`, () => ends > since || !!failure)).toBe(true);
    const reported = async (path: string) =>
      expect(
        await wait(`the watcher to report ${path}`, () => changes.includes(path)),
        `the watcher reports ${path}`,
      ).toBe(true);
    try {
      await built(0);
      expect(failure).toBeUndefined();
      expect(
        await wait('the first snapshot', () => snapshot(root)?.includes('# queries_viewerQuery · query') ?? false),
      ).toBe(true);
      // An edit that changes it: written again after that build.
      const before = snapshot(root);
      let since = ends;
      edit(root, 'src/contact.ts', 'return user?.name;', 'return user?.email;');
      await reported(join(root, 'src/contact.ts'));
      await built(since);
      expect(failure).toBeUndefined();
      expect(await wait('the snapshot to change', () => snapshot(root) !== before)).toBe(true);
      // Then a save of a module, after the write: once the watcher has reported it, it has
      // reported any write that came before, and none names the snapshot.
      since = ends;
      touch([join(root, 'src/name.ts')]);
      await reported(join(root, 'src/name.ts'));
      await built(since);
      expect(changes.filter((path) => path === file)).toEqual([]);
      expect(watched).not.toContain(file);
      expect(watched.filter((path) => file.startsWith(`${path}/`))).toEqual([]);
    } finally {
      await watcher.close();
    }
  });

  for (const framework of ['webpack', 'rspack'] as const) {
    it(`${framework}: written after each emit in watch mode, never in a one-off build`, async () => {
      for (const watchMode of [false, true]) {
        const root = project(`${framework}-${watchMode}`);
        const plugin = tactiql.raw({ config }, { framework }) as unknown as {
          buildStart(this: object): Promise<void>;
        } & Record<typeof framework, (compiler: object) => void>;
        const taps = new Map<string, () => void>();
        const hook = (name: string) => ({ tap: (_: string, fn: () => void) => void taps.set(name, fn) });
        plugin[framework]({
          context: root,
          watchMode,
          options: { mode: 'development' },
          hooks: { afterEmit: hook('afterEmit'), done: hook('done'), watchClose: hook('watchClose') },
        });
        await plugin.buildStart.call({ addWatchFile() {} });
        try {
          taps.get('afterEmit')!();
          expect(scheduled > 0, `watchMode: ${watchMode}`).toBe(watchMode);
          if (!watchMode) {
            expect(snapshot(root)).toBeUndefined();
            continue;
          }
          expect(await wrote(1)).toBe(true);
          expect(snapshot(root)).toContain('# queries_viewerQuery · query');
          const first = written(root);
          taps.get('afterEmit')!();
          expect(await wrote(2)).toBe(false);
          expect(written(root)).toBe(first);
        } finally {
          taps.get(watchMode ? 'watchClose' : 'done')!();
        }
      }
    });
  }

  it('a Rollup build writes none', async () => {
    const root = project('rollup-build');
    const bundle = await rollup({
      input: join(root, 'src', 'queries.ts'),
      external,
      plugins: [tactiqlRollup({ root, config }), typescript],
    });
    await bundle.generate({ format: 'esm' });
    await bundle.close();
    expect(snapshot(root)).toBeUndefined();
  });
});

describe('a one-off build and the committed snapshot', { timeout: compileLimit(1) }, () => {
  it('Rollup: says once which operations were renamed since the committed snapshot, as tactiql codegen --check says it', async () => {
    const root = project('renamed');
    // The snapshot as a dev server writes it.
    const session = new BuildSession({ config, snapshot: true });
    await session.start(root, { serve: true, production: false });
    expect(session.writeSnapshot()).toBe(true);
    session.close();
    // Committed while another module named queries was beside src/queries.ts: its operations had the directory in front.
    writeFileSync(join(root, SNAPSHOT), snapshot(root)!.replaceAll('# queries_', '# src_queries_'));
    const warned: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation((message: unknown) => void warned.push(String(message)));
    try {
      const bundle = await rollup({
        input: Object.fromEntries(entries.map((name) => [name, join(root, 'src', `${name}.ts`)])),
        external,
        plugins: [tactiqlRollup({ root, config }), typescript],
      });
      await bundle.generate({ dir: join(root, 'dist'), format: 'esm' });
      await bundle.close();
    } finally {
      warn.mockRestore();
    }
    // One warning for the build, not one per module: what tactiql codegen --check would say.
    expect(warned.filter((message) => message.includes('Renamed'))).toEqual([
      'tactiql: tactiql.operations.graphql, the committed operations snapshot, is not what this build sends. ' +
        "Renamed, because a module's name takes the directories that tell it apart from another module of its file name, and gives them back when that one goes. " +
        'src/queries.ts: src_queries_viewerQuery is now queries_viewerQuery. ' +
        'The persisted ids changed with the names: a server that allows only known ids needs the new manifest. Run "tactiql codegen" and commit it.',
    ]);
  });
});
