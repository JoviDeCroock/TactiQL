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
import nogql from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = join(here, '.scratch', `watch-${process.pid}`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function project(name: string): string {
  const root = join(scratch, name);
  mkdirSync(scratch, { recursive: true });
  cpSync(join(here, 'vitest-fixture'), root, { recursive: true });
  return root;
}

function edit(root: string, file: string, from: string, to: string): void {
  const path = join(root, file);
  const text = readFileSync(path, 'utf8');
  expect(text).toContain(from);
  writeFileSync(path, text.replace(from, to));
}

/** Watcher events, as Rollup and Rolldown emit them. */
interface Watcher {
  on(event: 'event', listener: (event: { code: string; error?: Error; result?: { close(): Promise<void> } }) => void): void;
  close(): Promise<void>;
}

describe('vite build --watch', { timeout: 180_000 }, () => {
  it('transforms a definition and a parent again when a reader, a child or the schema changes, or a module starts reading', async () => {
    const root = project('build-watch');
    const ends: string[] = [];
    let failure: Error | undefined;
    const watcher = (await build({
      root,
      configFile: false,
      logLevel: 'silent',
      mode: 'development',
      plugins: [nogql()],
      build: {
        watch: {},
        outDir: 'dist',
        minify: false,
        lib: { entry: ['src/name.ts', 'src/contact.ts', 'src/card.ts', 'src/settings.ts'], formats: ['es'] },
        rollupOptions: { external: (id) => !id.startsWith('.') && !id.startsWith('/') && !id.startsWith('\0') },
      },
    })) as unknown as Watcher;
    watcher.on('event', (event) => {
      if (event.code === 'BUNDLE_END') ends.push(event.code);
      if (event.code === 'ERROR') failure = event.error;
      void event.result?.close();
    });
    // Every chunk: the definition is in one of its own, shared by its readers.
    const output = () => readdirSync(join(root, 'dist')).map((file) => readFileSync(join(root, 'dist', file), 'utf8')).join('\n');
    const rebuilt = async (count: number) => {
      for (const started = Date.now(); ends.length < count;) {
        if (failure) throw failure;
        if (Date.now() - started > 60_000) throw new Error(`no rebuild ${count}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    };
    const viewerQuery = () => /query queries_viewerQuery \{[^"]*/.exec(output())![0];
    const cardQuery = () => /query card_\w+ \{[^"]*/.exec(output())![0];
    try {
      await rebuilt(1);
      expect(viewerQuery()).not.toContain('email');
      expect(cardQuery()).not.toContain('email');

      edit(root, 'src/contact.ts', 'return user?.name;', 'return user?.email;');
      await rebuilt(2);
      expect(viewerQuery()).toContain('email');

      edit(root, 'src/badge.ts', '${user.name}', '${user.email}');
      await rebuilt(3);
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
      await rebuilt(4);
      expect(viewerQuery()).toContain('handle');

      expect(/settings \{[^}]*/.exec(viewerQuery())![0]).not.toContain(' id\\n');
      edit(root, 'schema.graphql', 'type Settings {', 'type Settings {\n  id: ID!');
      await rebuilt(5);
      expect(/settings \{[^}]*/.exec(viewerQuery())![0]).toContain(' id\\n');
    } finally {
      await watcher.close();
    }
  });
});
