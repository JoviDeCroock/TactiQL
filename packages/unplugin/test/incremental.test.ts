/**
 * Builds that reuse what they transformed before (esbuild's `rebuild()`, Rolldown's and
 * Rollup's watch mode, Rollup's `cache` option): a module whose output depends on
 * another one must be transformed again when that one changes, also when it only now
 * starts to depend on it. A definition's document holds what its readers read, a
 * component's the fragments of its children, and every compiled module the schema's facts.
 */
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { watch as rolldownWatch } from 'rolldown';
import { rollup, watch as rollupWatch, type Plugin as RollupPlugin, type RollupCache } from 'rollup';
import { afterAll, describe, expect, it } from 'vitest';
import nogqlEsbuild from '../src/esbuild.ts';
import nogqlRolldown from '../src/rolldown.ts';
import nogqlRollup from '../src/rollup.ts';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'nogql-incremental-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The project of the Vitest test of the Vite plugin: a definition, its readers, a parent and child. */
function project(name: string): string {
  const root = join(scratch, name);
  cpSync(join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture'), root, { recursive: true });
  return root;
}

const entries = ['name', 'contact', 'card', 'settings'];
const config = { schema: 'schema.graphql' };

function edit(root: string, file: string, from: string, to: string): void {
  const path = join(root, file);
  const text = readFileSync(path, 'utf8');
  expect(text).toContain(from);
  writeFileSync(path, text.replace(from, to));
}

/** The documents in a build's output: the definition's and the parent's. */
function documents(code: string) {
  const viewer = /query queries_viewerQuery \{[^"]*/.exec(code)?.[0] ?? '';
  return {
    viewer,
    card: /query card_\w+ \{[^"]*/.exec(code)?.[0] ?? '',
    settings: /settings \{[^}]*/.exec(viewer)?.[0] ?? '',
  };
}

/**
 * Edits the project the same way between builds and checks each output: `build` builds
 * once more and returns the code of every output file.
 */
async function follows(root: string, build: () => Promise<string>): Promise<void> {
  const first = documents(await build());
  expect(first.viewer).toContain('name');
  expect(first.viewer).not.toContain('email');
  expect(first.card).not.toContain('email');

  // A reader reads another field: the definition's document has it.
  edit(root, 'src/contact.ts', 'return user?.name;', 'return user?.email;');
  expect(documents(await build()).viewer).toContain('email');

  // The child reads another field: the query of its parent spreads it.
  edit(root, 'src/badge.ts', '${user.name}', '${user.email}');
  expect(documents(await build()).card).toContain('email');

  // A module that did not run the definition starts to: it was not a dependency of it yet.
  edit(root, 'src/badge.ts', 'export function badge', [
    "import type { Client } from '@urql/core';",
    "import { connect } from './graphql';",
    "import { viewer } from './queries';",
    'export async function viewerHandle(client: Client) {',
    '  return (await connect(client).fetch(viewer))?.handle;',
    '}',
    'export function badge',
  ].join('\n'));
  const fourth = documents(await build());
  expect(fourth.viewer).toContain('handle');

  // Only the schema changes: Settings gets an id, which every selection of it includes.
  expect(fourth.settings).toContain('theme');
  expect(fourth.settings).not.toContain(' id\\n');
  edit(root, 'schema.graphql', 'type Settings {', 'type Settings {\n  id: ID!');
  expect(documents(await build()).settings).toContain(' id\\n');
}

/** Watcher events of Rollup and Rolldown, enough to wait for the next build. */
interface Watcher {
  on(event: 'event', listener: (event: { code: string; error?: unknown; result?: { close(): Promise<void> | void } }) => void): unknown;
  close(): Promise<void> | void;
}

/** Keeps the code of the last build's chunks (watch mode writes them, next to older ones). */
function capture() {
  const capture = {
    code: '',
    plugin: {
      name: 'capture',
      generateBundle(_: unknown, bundle: Record<string, { type: string; code?: string }>) {
        capture.code = Object.values(bundle).map((chunk) => chunk.code ?? '').join('\n');
      },
    },
  };
  return capture;
}

/**
 * A function that waits for a build of the project as it is now and returns its output:
 * the first build that started after the call (after the edit made before it), once the
 * watcher is idle. One write can start two builds (the watcher sees two changes), and
 * the next edit must not land in the middle of the second: that build may have read the
 * file before it, and no build after it would have the edit. Counting builds that end,
 * the second build of one edit would pass for the build of the next one.
 */
function builds(watcher: Watcher, output: () => string): () => Promise<string> {
  let started = 0;
  let ended = 0;
  let running = false;
  let endedAt = 0;
  let failure: unknown;
  watcher.on('event', (event) => {
    if (event.code === 'START') {
      started++;
      running = true;
    }
    if (event.code === 'END' || event.code === 'ERROR') {
      ended = started;
      running = false;
      endedAt = Date.now();
    }
    if (event.code === 'ERROR') failure = event.error;
    void event.result?.close();
  });
  let first = true;
  return async () => {
    // The first build starts by itself, perhaps before this call; later ones once the watcher sees the edit.
    const after = first ? 0 : started;
    first = false;
    // Idle: no build running, and none started in the moment after the last one ended (a
    // change seen while a build runs starts the next one right after it).
    const idle = () => !running && Date.now() - endedAt > 150;
    for (const since = Date.now(); ended <= after || !idle();) {
      if (failure) throw failure;
      if (Date.now() - since > 60_000) throw new Error(`no build after ${after}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return output();
  };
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

describe('incremental builds', { timeout: 180_000 }, () => {
  it('esbuild context().rebuild()', async () => {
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
      await follows(root, async () => (await context.rebuild()).outputFiles!.map((file) => file.text).join('\n'));
    } finally {
      await context.dispose();
    }
  });

  it('Rolldown watch mode', async () => {
    const root = project('rolldown');
    const output = capture();
    const watcher = rolldownWatch({
      cwd: root,
      input: Object.fromEntries(entries.map((name) => [name, join(root, 'src', `${name}.ts`)])),
      external,
      plugins: [nogqlRolldown({ root, config }), output.plugin],
      output: { dir: join(root, 'dist'), format: 'esm' },
    }) as unknown as Watcher;
    try {
      await follows(root, builds(watcher, () => output.code));
    } finally {
      await watcher.close();
    }
  });

  it('Rollup watch mode', async () => {
    const root = project('rollup');
    const output = capture();
    const watcher = rollupWatch({
      input: Object.fromEntries(entries.map((name) => [name, join(root, 'src', `${name}.ts`)])),
      external,
      plugins: [nogqlRollup({ root, config }), typescript, output.plugin],
      output: { dir: join(root, 'dist'), format: 'esm' },
    }) as unknown as Watcher;
    try {
      await follows(root, builds(watcher, () => output.code));
    } finally {
      await watcher.close();
    }
  });

  it("Rollup's cache option, a new build each time", async () => {
    const root = project('rollup-cache');
    let cache: RollupCache | undefined;
    await follows(root, async () => {
      const bundle = await rollup({
        input: Object.fromEntries(entries.map((name) => [name, join(root, 'src', `${name}.ts`)])),
        external,
        cache,
        plugins: [nogqlRollup({ root, config }), typescript],
      });
      cache = bundle.cache;
      const { output } = await bundle.generate({ format: 'esm' });
      await bundle.close();
      return output.map((chunk) => (chunk.type === 'chunk' ? chunk.code : '')).join('\n');
    });
  });
});
