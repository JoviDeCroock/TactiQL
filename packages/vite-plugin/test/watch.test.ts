/**
 * `vite build --watch` rebuilds with the modules it transformed before: one whose output
 * depends on a changed module (a definition on its readers, a component on its
 * children, any compiled module on the schema) must be transformed again.
 */
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import nogql from '../src/index.ts';
import { rolldownWatch } from './watching.ts';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = join(here, '.scratch', `watch-${process.pid}`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function project(name: string): string {
  const root = join(scratch, name);
  mkdirSync(scratch, { recursive: true });
  cpSync(join(here, 'vitest-fixture'), root, { recursive: true });
  return root;
}

/** When the last edit was made: a build that started before it does not show it. */
let edited = 0;

function edit(root: string, file: string, from: string, to: string): void {
  const path = join(root, file);
  const text = readFileSync(path, 'utf8');
  expect(text).toContain(from);
  edited = Date.now();
  writeFileSync(path, text.replace(from, to));
}

/** Watcher events, as Rollup and Rolldown emit them. */
interface Watcher {
  on(event: 'event', listener: (event: { code: string; error?: Error; result?: { close(): Promise<void> } }) => void): void;
  close(): Promise<void>;
}

describe('vite build --watch', { timeout: compileLimit(7) }, () => {
  it('transforms a definition and a parent again when a reader, a child or the schema changes, or a module starts reading', async () => {
    const root = project('build-watch');
    /** When each build started and ended. */
    const builds: { started: number; ended?: number }[] = [];
    let failure: Error | undefined;
    const watcher = (await build({
      root,
      configFile: false,
      logLevel: 'silent',
      mode: 'development',
      plugins: [nogql()],
      build: {
        watch: rolldownWatch,
        outDir: 'dist',
        minify: false,
        lib: { entry: ['src/name.ts', 'src/contact.ts', 'src/card.ts', 'src/settings.ts'], formats: ['es'] },
        rollupOptions: { external: (id) => !id.startsWith('.') && !id.startsWith('/') && !id.startsWith('\0') },
      },
    })) as unknown as Watcher;
    watcher.on('event', (event) => {
      if (event.code === 'START') builds.push({ started: Date.now() });
      if (event.code === 'END') (builds.at(-1) ?? { ended: 0 }).ended = Date.now();
      if (event.code === 'ERROR') failure = event.error;
      void event.result?.close();
    });
    // Every chunk: the definition is in one of its own, shared by its readers.
    const output = () => readdirSync(join(root, 'dist')).map((file) => readFileSync(join(root, 'dist', file), 'utf8')).join('\n');
    // Waits for a build that started after the last edit, and then for the watcher to go
    // quiet: one edit can start more than one build (a schema change rewrites the generated
    // module, which the bundle imports), and each empties the output directory first.
    const rebuilt = async () => {
      for (const started = Date.now(); ;) {
        if (failure) throw failure;
        const last = builds.at(-1);
        if (last?.ended && Date.now() - last.ended > 1000 && builds.some((build) => build.started >= edited)) return;
        if (Date.now() - started > 60_000) throw new Error(`no rebuild after ${edited}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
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

      edit(root, 'src/badge.ts', 'export function badge', [
        "import type { Client } from '@urql/core';",
        "import { connect } from './graphql';",
        "import { viewer } from './queries';",
        'export async function viewerHandle(client: Client) {',
        '  return (await connect(client).fetch(viewer))?.handle;',
        '}',
        'export function badge',
      ].join('\n'));
      await rebuilt();
      expect(viewerQuery()).toContain('handle');

      expect(/settings \{[^}]*/.exec(viewerQuery())![0]).not.toContain(' id\\n');
      edit(root, 'schema.graphql', 'type Settings {', 'type Settings {\n  id: ID!');
      await rebuilt();
      expect(/settings \{[^}]*/.exec(viewerQuery())![0]).toContain(' id\\n');
    } finally {
      await watcher.close();
    }
  });
});
