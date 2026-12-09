/**
 * Builds that reuse what they transformed before (Rollup's and Rolldown's watch mode,
 * esbuild's `rebuild()`) and files a module's output depends on although no read names
 * them: a constant a key is, an interface a helper takes, a `Pick<>` alias, a
 * re-exported constant argument, a union of field names; and modules that appear in the
 * project or leave it without being imported by the bundle (see the Vite plugin's
 * `deps.ts`, whose project these tests share).
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as esbuild from 'esbuild';
import { watch as rolldownWatch } from 'rolldown';
import { watch as rollupWatch, type Plugin as RollupPlugin } from 'rollup';
import { afterAll, describe, expect, it } from 'vitest';
import type { BackendName } from '@nogql/compiler';
import nogqlEsbuild from '../src/esbuild.ts';
import nogqlRolldown from '../src/rolldown.ts';
import nogqlRollup from '../src/rollup.ts';
import { depsProject, describeFailure, documentsIn, eventually, holds, membershipSteps, scratch, typeSteps } from '../../vite-plugin/test/deps.ts';

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const steps = [...typeSteps, ...membershipSteps];
const entries = ['queries', 'provider', 'list', 'contact', 'reader', 'badge'];
const files: Record<string, string> = { queries: 'queries.ts', provider: 'provider.tsx', list: 'list.ts', contact: 'contact.ts', reader: 'reader.tsx', badge: 'badge.ts' };
const external = (id: string) => !id.startsWith('.') && !id.startsWith('/') && !id.startsWith('\0');

/** Rollup reads neither TypeScript nor imports without extensions. */
const typescript: RollupPlugin = {
  name: 'typescript',
  resolveId(source, importer) {
    if (!importer || !source.startsWith('.')) return null;
    const base = join(dirname(importer), source);
    return ['.ts', '.tsx', '.js'].map((extension) => base + extension).find((file) => existsSync(file)) ?? null;
  },
  transform(code, id) {
    if (!/\.tsx?$/.test(id)) return null;
    const result = esbuild.transformSync(code, { loader: id.endsWith('.tsx') ? 'tsx' : 'ts', jsx: 'automatic', format: 'esm', sourcemap: true });
    return { code: result.code, map: result.map };
  },
};

/** Watcher events of Rollup and Rolldown. */
interface Watcher {
  on(event: 'event', listener: (event: { code: string; error?: unknown; result?: { close(): Promise<void> | void } }) => void): unknown;
  close(): Promise<void> | void;
}

/** The code of the last build, the error of the watcher, and whether it is between builds. */
interface State {
  code: string;
  failure: unknown;
  idle: boolean;
}

function listen(watcher: Watcher, state: State): void {
  watcher.on('event', (event) => {
    // The watcher watches the files of a build once it ends.
    if (event.code === 'START') state.idle = false;
    if (event.code === 'END') state.idle = true;
    if (event.code === 'ERROR') state.failure = event.error;
    void event.result?.close();
  });
}

function capture(state: State) {
  return {
    name: 'capture',
    generateBundle(_: unknown, bundle: Record<string, { type: string; code?: string }>) {
      state.code = Object.values(bundle).map((chunk) => chunk.code ?? '').join('\n');
    },
  };
}

/**
 * Applies each step and waits for a build with the document it expects. `settle`: how
 * long to wait after a build before the next edit, for a watcher that starts watching the
 * files of a build some time after it ends and does not say when.
 */
async function watches(root: string, state: State, settle = 0): Promise<void> {
  expect(await eventually(() => state.idle || !!state.failure, 60_000)).toBe(true);
  for (const step of steps) {
    await new Promise((resolve) => setTimeout(resolve, settle));
    step.apply(root);
    const ok = await eventually(() => !!state.failure || (state.idle && holds(step, documentsIn(state.code))));
    if (!state.failure) await eventually(() => state.idle);
    if (state.failure) throw state.failure;
    expect(ok, describeFailure(step, documentsIn(state.code))).toBe(true);
  }
}

describe.each<BackendName>(['typescript', 'tsrs'])('what a compiled module depends on, on %s', (backend) => {
  const config = { schema: 'schema.graphql', backend };
  const input = (root: string) => Object.fromEntries(entries.map((name) => [name, join(root, 'src', files[name]!)]));

  it('Rollup watch mode', { timeout: 180_000 }, async () => {
    const root = depsProject(`rollup-${backend}`);
    const state: State = { code: '', failure: undefined, idle: false };
    const watcher = rollupWatch({
      input: input(root),
      external,
      plugins: [nogqlRollup({ root, config }), typescript, capture(state)],
      output: { dir: join(root, 'dist'), format: 'esm' },
    }) as unknown as Watcher;
    listen(watcher, state);
    try {
      // Rollup's watcher (chokidar) adds the files of a build after the build ends: an
      // edit right after it can go unseen (9 of 10 runs under CPU load, 0 of 6 with this).
      await watches(root, state, 1500);
    } finally {
      await watcher.close();
    }
  });

  it('Rolldown watch mode', { timeout: 180_000 }, async () => {
    const root = depsProject(`rolldown-${backend}`);
    const state: State = { code: '', failure: undefined, idle: false };
    const watcher = rolldownWatch({
      cwd: root,
      input: input(root),
      external,
      transform: { jsx: 'react-jsx' },
      plugins: [nogqlRolldown({ root, config }), capture(state)],
      output: { dir: join(root, 'dist'), format: 'esm' },
    }) as unknown as Watcher;
    listen(watcher, state);
    try {
      await watches(root, state);
    } finally {
      await watcher.close();
    }
  });

  it('esbuild context().rebuild()', { timeout: 180_000 }, async () => {
    const root = depsProject(`esbuild-${backend}`);
    const context = await esbuild.context({
      absWorkingDir: root,
      entryPoints: entries.map((name) => `src/${files[name]}`),
      bundle: true,
      format: 'esm',
      jsx: 'automatic',
      outdir: 'dist',
      write: false,
      packages: 'external',
      plugins: [nogqlEsbuild({ config })],
      logLevel: 'silent',
    });
    try {
      const rebuild = async () => (await context.rebuild()).outputFiles!.map((file) => file.text).join('\n');
      await rebuild();
      for (const step of steps) {
        step.apply(root);
        const documents = documentsIn(await rebuild());
        expect(holds(step, documents), describeFailure(step, documents)).toBe(true);
      }
    } finally {
      await context.dispose();
    }
  });

  it('esbuild context().watch() follows unbundled readers without an explicit rebuild', async () => {
    const root = depsProject(`esbuild-native-watch-${backend}`);
    const tsconfigFile = join(root, 'tsconfig.json');
    const tsconfig = JSON.parse(readFileSync(tsconfigFile, 'utf8'));
    tsconfig.include.push('app/screens');
    writeFileSync(tsconfigFile, JSON.stringify(tsconfig));
    const directory = join(root, 'src', 'screens');
    mkdirSync(directory);
    const reader = join(directory, 'reader.ts');
    const incidental = join(directory, 'incidental.ts');
    writeFileSync(incidental, 'export const placeholder = true;');
    const read = (field: string, source = '..') => `import type { Client } from '@urql/core';
import { connect } from '${source}/graphql';
import { viewer } from '${source}/queries';
export async function read(client: Client) { return (await connect(client).fetch(viewer))?.${field}; }
`;

    let viewer = '';
    let errors: esbuild.Message[] = [];
    async function expectFields(present: string, absent?: string) {
      const has = (field: string) => new RegExp(`\\b${field}\\b`).test(viewer);
      const matches = () => has(present) && (!absent || !has(absent));
      const finished = await eventually(() => errors.length > 0 || matches());
      expect(errors).toEqual([]);
      expect(finished, viewer).toBe(true);
    }
    const context = await esbuild.context({
      absWorkingDir: root, entryPoints: ['src/queries.ts'], bundle: true, format: 'esm',
      write: false, packages: 'external', logLevel: 'silent',
      plugins: [nogqlEsbuild({ config }), {
        name: 'capture',
        setup(build) {
          build.onEnd((result) => {
            errors = result.errors;
            viewer = documentsIn(result.outputFiles?.[0]?.text ?? '').viewer;
          });
        },
      }],
    });
    try {
      await context.watch();
      await expectFields('name', 'avatar');
      writeFileSync(reader, read('avatar'));
      await expectFields('avatar');
      writeFileSync(incidental, read('handle'));
      await expectFields('handle');
      rmSync(reader);
      await expectFields('handle', 'avatar');
      const futureRoot = join(root, 'app', 'screens');
      mkdirSync(futureRoot, { recursive: true });
      writeFileSync(join(futureRoot, 'reader.ts'), read('avatar', '../../src'));
      await expectFields('avatar');
    } finally {
      await context.dispose();
    }
  });
});
