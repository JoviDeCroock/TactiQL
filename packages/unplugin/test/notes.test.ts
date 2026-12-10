/**
 * Notes (NOGQL1342) through the bundlers without Vite: none, in a build or a rebuild. The session
 * starts with `serve: false` for every bundler (`src/index.ts`), and notes are made for a dev
 * server only (`BuildSession.transform`: "a build prints no notes"); the Vite dev server
 * (vite-plugin/test/dev.test.ts) and `next dev` (next/test/loader-notes.test.ts) print them. This
 * pins what is so; a watch mode that prints them is a change to make on purpose.
 */
import { cpSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { afterAll, describe, expect, it } from 'vitest';
import nogqlEsbuild from '../src/esbuild.ts';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'nogql-notes-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A module whose guard the query cannot keep: `user.handle === 'ada'` is query data. */
const guarded = (marker: string, extra = '') => [
  "import type { Client } from '@urql/core';",
  "import { badge } from './badge';",
  "import { connect } from './graphql';",
  `export const marker = '${marker}';`,
  'export async function guarded(client: Client) {',
  '  const user = await connect(client).query((query) => query.viewer);',
  "  return user && user.handle === 'ada' ? badge(user) : '';",
  '}',
  extra,
].join('\n');

const second = [
  'export async function other(client: Client) {',
  '  const user = await connect(client).query((query) => query.viewer);',
  "  return user && user.handle === 'bob' ? badge(user) : '';",
  '}',
  '',
].join('\n');

describe('notes in an incremental build', { timeout: 180_000 }, () => {
  it('esbuild context().rebuild(): no note, on the first build or a rebuild that brings another', async () => {
    const root = join(scratch, 'esbuild');
    cpSync(join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture'), root, { recursive: true });
    const file = join(root, 'src', 'guarded.ts');
    writeFileSync(file, guarded('one'));
    const context = await esbuild.context({
      absWorkingDir: root,
      entryPoints: ['src/guarded.ts'],
      bundle: true,
      format: 'esm',
      outdir: 'dist',
      write: false,
      packages: 'external',
      plugins: [nogqlEsbuild({ config: { schema: 'schema.graphql' } })],
      logLevel: 'silent',
    });
    const notes = async () => {
      const result = await context.rebuild();
      return { code: result.outputFiles!.map((output) => output.text).join('\n'), notes: result.warnings.map((warning) => warning.text).filter((text) => text.includes('NOGQL1342')) };
    };
    try {
      const first = await notes();
      expect(first.code).toContain('"one"');
      expect(first.notes).toEqual([]);
      writeFileSync(file, guarded('two', second));
      const again = await notes();
      expect(again.code).toContain('"two"');
      expect(again.notes).toEqual([]);
    } finally {
      await context.dispose();
    }
  });
});
