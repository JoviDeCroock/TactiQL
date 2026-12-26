/**
 * Notes (TACTIQL1342, TACTIQL1349) through the bundlers without Vite: none in a one-off build, as
 * in a dev server in a watched one. The session starts with `serve: false` for every bundler
 * (`src/index.ts`) and is told it is watched (`BuildSession.watching`): by webpack's and
 * Rspack's `watchRun`, Rollup's and Rolldown's `meta.watchMode`, and for esbuild by a build of a
 * context after its first (a rebuild, watch or serve). The Vite dev server
 * (vite-plugin/test/dev.test.ts) and `next dev` (next/test/loader-notes.test.ts) print them too.
 */
import { cpSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import tactiqlEsbuild from '../src/esbuild.ts';
import { linkRuntime } from '../../compiler/test/projectRuntime.ts';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-notes-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A module whose guard the query cannot keep: `user.handle === 'ada'` is query data. */
const guarded = (marker: string, extra = '') =>
  [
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

describe('notes in an incremental build', { timeout: compileLimit(1) }, () => {
  it('esbuild.build(): a one-off build makes no note', async () => {
    const root = join(scratch, 'esbuild-once');
    cpSync(join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture'), root, { recursive: true });
    linkRuntime(root);
    writeFileSync(join(root, 'src', 'guarded.ts'), guarded('once', second));
    const result = await esbuild.build({
      absWorkingDir: root,
      entryPoints: ['src/guarded.ts'],
      bundle: true,
      format: 'esm',
      outdir: 'dist',
      write: false,
      packages: 'external',
      plugins: [tactiqlEsbuild({ config: { schema: 'schema.graphql' } })],
      logLevel: 'silent',
    });
    expect(result.outputFiles!.map((output) => output.text).join('\n')).toContain('"once"');
    expect(result.warnings.filter((warning) => warning.text.includes('TACTIQL1342'))).toEqual([]);
  });

  it('esbuild context().rebuild(): no note on the first build; a rebuild is watched, and says each note once', async () => {
    const root = join(scratch, 'esbuild');
    cpSync(join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture'), root, { recursive: true });
    linkRuntime(root);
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
      plugins: [tactiqlEsbuild({ config: { schema: 'schema.graphql' } })],
      logLevel: 'silent',
    });
    const notes = async () => {
      const result = await context.rebuild();
      return {
        code: result.outputFiles!.map((output) => output.text).join('\n'),
        notes: result.warnings.map((warning) => warning.text).filter((text) => text.includes('TACTIQL1342')),
      };
    };
    try {
      const first = await notes();
      expect(first.code).toContain('"one"');
      expect(first.notes).toEqual([]);
      writeFileSync(file, guarded('two', second));
      const again = await notes();
      expect(again.code).toContain('"two"');
      expect(again.notes).toHaveLength(2);
      expect(again.notes[0]).toContain('"user.handle === \'ada\'" is query data');
      // Said once: a rebuild with nothing new says nothing again.
      writeFileSync(file, guarded('three', second));
      const third = await notes();
      expect(third.code).toContain('"three"');
      expect(third.notes).toEqual([]);
    } finally {
      await context.dispose();
    }
  });
});
