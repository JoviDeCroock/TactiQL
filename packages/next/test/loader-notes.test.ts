/**
 * `next dev`: the loader prints a note (TACTIQL1342) once, on the compile that brings it, not again
 * on every compile while it stays, as the Vite dev server does (vite-plugin/test/dev.test.ts). The
 * loader is called as webpack and Turbopack call it, on the Vite plugin's test project.
 */
import { mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { LoaderOptions } from '../src/loader.ts';
import { guarded, second } from '../../vite-plugin/test/fixture-project.ts';
import { load, project } from './loader-project.ts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-loader-notes-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Writes a module with a later modification time than the loader saw: what an editor's save is to it. */
let saved = Date.now() / 1000;
function save(file: string, text: string): void {
  writeFileSync(file, text);
  saved += 2;
  utimesSync(file, saved, saved);
}

describe('next dev: notes', { timeout: compileLimit(1) }, () => {
  it('prints a note once, on the compile that brings it, not again while it stays', async () => {
    const root = project(scratch, 'dev');
    const file = join(root, 'src', 'guarded.ts');
    const options: LoaderOptions = { root, config: { schema: 'schema.graphql' } };
    const notes = (warnings: string[]) => warnings.filter((warning) => warning.includes('TACTIQL1342'));

    save(file, guarded('one'));
    const first = await load(options, file);
    expect(first.code).toContain("'one'");
    expect(notes(first.warnings)).toEqual([
      expect.stringContaining(`TACTIQL1342: "user.handle === 'ada'" is query data`),
    ]);
    // Saved again with the guard still there: compiled again, not printed again.
    save(file, guarded('two'));
    const again = await load(options, file);
    expect(again.code).toContain("'two'");
    expect(notes(again.warnings)).toEqual([]);
    // A save that brings a second one prints that one only.
    save(file, '// A line above moves the first note: it is not new.\n' + guarded('three', second));
    const third = await load(options, file);
    expect(third.code).toContain("'three'");
    expect(notes(third.warnings)).toEqual([expect.stringContaining(`"user.handle === 'bob'" is query data`)]);
  });

  it('next build prints none', async () => {
    const root = project(scratch, 'build');
    const file = join(root, 'src', 'guarded.ts');
    save(file, guarded('one'));
    const built = await load({ root, config: { schema: 'schema.graphql' } }, file, 'production');
    expect(built.code).toContain("'one'");
    expect(built.warnings.filter((warning) => warning.includes('TACTIQL1342'))).toEqual([]);
  });
});
