/**
 * `next dev`: the loader prints a note (TACTIQL1342) once, on the compile that brings it, not again
 * on every compile while it stays, as the Vite dev server does (vite-plugin/test/dev.test.ts). The
 * loader is called as webpack and Turbopack call it, on the Vite plugin's test project.
 */
import { cpSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import tactiqlLoader, { type LoaderOptions } from '../src/loader.ts';
import { linkRuntime } from '../../compiler/test/projectRuntime.ts';

// Sessions in this process, where the test sees them: the shared compiler process has its own test (shared-compiler.test.ts).
process.env.TACTIQL_NEXT_SHARED_COMPILER = '0';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-loader-notes-')));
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

/** Runs the loader on a module as webpack would: its code and the warnings it emitted. */
function load(
  options: LoaderOptions,
  file: string,
  code: string,
  mode: string,
): Promise<{ code: string; warnings: string[] }> {
  const warnings: string[] = [];
  return new Promise((resolve, reject) => {
    tactiqlLoader.call(
      {
        resourcePath: file,
        mode,
        getOptions: () => options,
        async: () => (error, output) => (error ? reject(error) : resolve({ code: output ?? '', warnings })),
        addDependency: () => {},
        addContextDependency: () => {},
        emitWarning: (warning) => void warnings.push(warning.message),
      },
      code,
    );
  });
}

/** Writes a module with a later modification time than the loader saw: what an editor's save is to it. */
let saved = Date.now() / 1000;
function save(file: string, text: string): string {
  writeFileSync(file, text);
  saved += 2;
  utimesSync(file, saved, saved);
  return text;
}

describe('next dev: notes', { timeout: compileLimit(1) }, () => {
  it('prints a note once, on the compile that brings it, not again while it stays', async () => {
    const root = join(scratch, 'dev');
    cpSync(join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture'), root, { recursive: true });
    linkRuntime(root);
    const file = join(root, 'src', 'guarded.ts');
    const options: LoaderOptions = { root, config: { schema: 'schema.graphql' } };
    const notes = (warnings: string[]) => warnings.filter((warning) => warning.includes('TACTIQL1342'));

    const first = await load(options, file, save(file, guarded('one')), 'development');
    expect(first.code).toContain("'one'");
    expect(notes(first.warnings)).toEqual([
      expect.stringContaining(`TACTIQL1342: "user.handle === 'ada'" is query data`),
    ]);
    // Saved again with the guard still there: compiled again, not printed again.
    const again = await load(options, file, save(file, guarded('two')), 'development');
    expect(again.code).toContain("'two'");
    expect(notes(again.warnings)).toEqual([]);
    // A save that brings a second one prints that one only.
    const third = await load(
      options,
      file,
      save(
        file,
        '// A line above moves the first note: it is not new.\n' +
          guarded(
            'three',
            [
              'export async function other(client: Client) {',
              '  const user = await connect(client).query((query) => query.viewer);',
              "  return user && user.handle === 'bob' ? badge(user) : '';",
              '}',
              '',
            ].join('\n'),
          ),
      ),
      'development',
    );
    expect(third.code).toContain("'three'");
    expect(notes(third.warnings)).toEqual([expect.stringContaining(`"user.handle === 'bob'" is query data`)]);
  });

  it('next build prints none', async () => {
    const root = join(scratch, 'build');
    cpSync(join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture'), root, { recursive: true });
    linkRuntime(root);
    const file = join(root, 'src', 'guarded.ts');
    const built = await load(
      { root, config: { schema: 'schema.graphql' } },
      file,
      save(file, guarded('one')),
      'production',
    );
    expect(built.code).toContain("'one'");
    expect(built.warnings.filter((warning) => warning.includes('TACTIQL1342'))).toEqual([]);
  });
});
