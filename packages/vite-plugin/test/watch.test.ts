/**
 * `vite build --watch` rebuilds with the modules it transformed before: one whose output
 * depends on a changed module (a definition on its readers, a component on its
 * children, any compiled module on the schema) must be transformed again.
 */
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { liveWatchdogs } from '@tactiql/compiler';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { compileLimit, lookUntil } from '../../../vitest.shared.ts';
import tactiql from '../src/index.ts';
import { viteBuildWatch } from './watching.ts';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = join(here, '.scratch', `watch-${process.pid}`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function project(name: string): string {
  const root = join(scratch, name);
  mkdirSync(scratch, { recursive: true });
  cpSync(join(here, 'vitest-fixture'), root, { recursive: true });
  return root;
}

/** The last edit, and how many builds had started before it: the builds after it show it. */
let edited = { file: '', after: 0 };

/** How many builds the watcher started (see the test's `builds`). */
let started = () => 0;

function edit(root: string, file: string, from: string, to: string): void {
  const path = join(root, file);
  const text = readFileSync(path, 'utf8');
  expect(text).toContain(from);
  edited = { file, after: started() };
  writeFileSync(path, text.replace(from, to));
}

/** Watcher events, as Rollup and Rolldown emit them. */
interface Watcher {
  on(event: 'change', listener: (id: string) => void): void;
  on(
    event: 'event',
    listener: (event: { code: string; error?: Error; result?: { close(): Promise<void> } }) => void,
  ): void;
  close(): Promise<void>;
}

describe('vite build --watch', { timeout: compileLimit(7) }, () => {
  it('retries startup when a missing config import appears and when the schema alone is fixed', async () => {
    const watchdogs = liveWatchdogs();
    const root = project('schema-retry');
    const config = join(root, 'tactiql.config.ts');
    const settings = join(root, 'settings.mjs');
    const options = readFileSync(config);
    writeFileSync(config, "export { default } from './settings.mjs';\n");
    const schema = join(root, 'schema.graphql');
    const original = readFileSync(schema);
    writeFileSync(schema, 'type Query {');
    const watcher = (await build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [tactiql()],
      build: {
        watch: viteBuildWatch,
        minify: false,
        lib: { entry: 'src/name.ts', formats: ['es'], fileName: 'app' },
        rollupOptions: { external: [/^@tactiql\/runtime/] },
      },
    })) as unknown as Watcher;
    const failures: string[] = [];
    let built = false;
    watcher.on('event', (event) => {
      if (event.code === 'ERROR') failures.push(String(event.error));
      if (event.code === 'BUNDLE_END') built = true;
      void event.result?.close();
    });
    try {
      await vi.waitFor(() => expect(failures[0]).toContain('settings.mjs'), { timeout: compileLimit(1) });
      writeFileSync(settings, options);
      await vi.waitFor(() => expect(failures.join('\n')).toContain('Syntax Error'), { timeout: compileLimit(1) });
      writeFileSync(schema, original);
      await vi.waitFor(() => expect(built, failures.join('\n')).toBe(true), { timeout: compileLimit(1) });
      const code = readdirSync(join(root, 'dist'))
        .filter((name) => /\.m?js$/.test(name))
        .map((name) => readFileSync(join(root, 'dist', name), 'utf8'))
        .join('\n');
      expect(code).toContain('queries_viewerQuery');
    } finally {
      await watcher.close();
      // The worker exits asynchronously. The next watch should see the original count.
      await vi.waitFor(() => expect(liveWatchdogs()).toBe(watchdogs), { timeout: compileLimit(1) });
    }
  });

  it('transforms a definition and a parent again when a reader, a child or the schema changes, or a module starts reading', async () => {
    const root = project('build-watch');
    // The compiler's watchdog of the checker (a thread), which closing the watcher ends.
    const watchdogs = liveWatchdogs();
    const begun = Date.now();
    /** Each build's start and end, and each change the watcher reported, in ms since the test began: a failure shows them. */
    const journal: string[] = [];
    const log = (what: string) => journal.push(`${Date.now() - begun} ms: ${what}`);
    /** The builds, each with how many changes the watcher had reported when it started. */
    const builds: { changes: number; ended: boolean }[] = [];
    let changes = 0;
    started = () => builds.length;
    let failure: Error | undefined;
    const watcher = (await build({
      root,
      configFile: false,
      logLevel: 'silent',
      mode: 'development',
      plugins: [tactiql()],
      build: {
        watch: viteBuildWatch,
        outDir: 'dist',
        minify: false,
        lib: { entry: ['src/name.ts', 'src/contact.ts', 'src/card.ts', 'src/settings.ts'], formats: ['es'] },
        rollupOptions: { external: (id) => !id.startsWith('.') && !id.startsWith('/') && !id.startsWith('\0') },
      },
    })) as unknown as Watcher;
    watcher.on('change', (id) => {
      changes++;
      log(`change of ${relative(root, id)}`);
    });
    watcher.on('event', (event) => {
      if (event.code === 'START') {
        builds.push({ changes, ended: false });
        log(`build ${builds.length} started`);
      }
      if (event.code === 'END') {
        builds.at(-1)!.ended = true;
        log(`build ${builds.length} ended`);
      }
      if (event.code === 'ERROR') failure = event.error;
      void event.result?.close();
    });
    // Every chunk: the definition is in one of its own, shared by its readers.
    const output = () =>
      readdirSync(join(root, 'dist'))
        .map((file) => readFileSync(join(root, 'dist', file), 'utf8'))
        .join('\n');
    // Waits for the builds the last edit starts to end: one, or two for a schema change (it
    // rewrites the generated module, which the bundle imports), and for one more after any
    // change the watcher reported once the last build had started. Each build empties the
    // output directory first, so none may be running. The polling watcher sees an edit made
    // as a build ends: it watches a build's files before the build ends.
    // How long each wait for a rebuild may take: a rebuild takes about a second alone.
    const wait = 20_000;
    const rebuilt = async (count = 1) => {
      const wanted = edited.after + count;
      const settled = () =>
        builds.length >= wanted && builds.every((build) => build.ended) && builds.at(-1)!.changes === changes;
      // A look every 20 ms, given up after `wait` ms and `wait / 20` looks (lookUntil's rule).
      await lookUntil(
        () => !!failure || settled(),
        (done) => done,
        { timeout: wait, every: 20 },
      );
      if (failure) throw failure;
      if (!settled()) {
        const waiting =
          builds.length < wanted
            ? `build ${builds.length + 1} of ${wanted} to start`
            : builds.some((build) => !build.ended)
              ? `build ${builds.length} to end`
              : 'a build after the last change';
        throw new Error(
          `waited for ${waiting}${edited.file ? `, after the edit of ${edited.file}` : ''}:\n${journal.join('\n')}`,
        );
      }
    };
    const viewerQuery = () => /query queries_viewerQuery \{[^"]*/.exec(output())![0];
    const cardQuery = () => /query card_\w+ \{[^"]*/.exec(output())![0];
    try {
      await rebuilt();
      expect(viewerQuery()).not.toContain('email');
      expect(cardQuery()).not.toContain('email');

      edit(root, 'src/contact.ts', 'return user?.name;', 'return user?.email;');
      await rebuilt();
      expect(viewerQuery()).toContain('email');

      edit(root, 'src/badge.ts', '${user.name}', '${user.email}');
      await rebuilt();
      expect(cardQuery()).toContain('email');

      edit(
        root,
        'src/badge.ts',
        'export function badge',
        [
          "import type { Client } from '@urql/core';",
          "import { connect } from './graphql';",
          "import { viewer } from './queries';",
          'export async function viewerHandle(client: Client) {',
          '  return (await connect(client).fetch(viewer))?.handle;',
          '}',
          'export function badge',
        ].join('\n'),
      );
      await rebuilt();
      expect(viewerQuery()).toContain('handle');

      expect(/settings \{[^}]*/.exec(viewerQuery())![0]).not.toContain(' id\\n');
      edit(root, 'schema.graphql', 'type Settings {', 'type Settings {\n  id: ID!');
      await rebuilt(2);
      expect(/settings \{[^}]*/.exec(viewerQuery())![0]).toContain(' id\\n');

      // The config still in use has no dependency on this new helper.
      // Creating just the helper must switch the build to the edited config.
      edit(
        root,
        'tactiql.config.ts',
        'export default {',
        "import keyFields from './keys.mjs';\nexport default { keyFields,",
      );
      await rebuilt();
      expect(viewerQuery()).toContain(' id\\n');
      edited = { file: 'keys.mjs', after: started() };
      writeFileSync(join(root, edited.file), 'export default false;\n');
      await rebuilt();
      expect(viewerQuery()).not.toContain(' id\\n');
    } finally {
      await watcher.close();
    }
    await vi.waitFor(() => expect(liveWatchdogs()).toBe(watchdogs), { timeout: compileLimit(1) });
  });
});
