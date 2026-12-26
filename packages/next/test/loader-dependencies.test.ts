/**
 * What the loader tells webpack a module depends on. Webpack compiles a module again only when
 * one of those files changes, and never asks the session which modules an edit affects. A
 * module whose output a module it does not know of yet can change (one that starts importing
 * the definition it reads, and so becomes another reader) depends on every module of the
 * project and on the project's directories, as a module with operations does. Called as
 * webpack calls the loader, on the Vite plugin's test project.
 */
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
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
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-loader-dependencies-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Runs the loader on a module as webpack would: the files and directories it was told of. */
function load(options: LoaderOptions, file: string): Promise<{ files: string[]; directories: string[] }> {
  const files: string[] = [];
  const directories: string[] = [];
  return new Promise((resolve, reject) => {
    tactiqlLoader.call(
      {
        resourcePath: file,
        mode: 'development',
        getOptions: () => options,
        async: () => (error) =>
          error
            ? reject(error)
            : resolve({ files: [...new Set(files)].sort(), directories: [...new Set(directories)].sort() }),
        addDependency: (dependency) => void files.push(dependency),
        addContextDependency: (directory) => void directories.push(directory),
        emitWarning: () => {},
      },
      readFileSync(file, 'utf8'),
    );
  });
}

describe('next dev: dependencies', { timeout: compileLimit(1) }, () => {
  it('a reader a new module can change depends on every module; one no module can, on what it reads', async () => {
    const root = join(scratch, 'dev');
    cpSync(join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture'), root, { recursive: true });
    linkRuntime(root);
    const options: LoaderOptions = { root, config: { schema: 'schema.graphql' } };
    const src = (file: string) => join(root, 'src', file);

    // `name.ts` reads the definition in `queries.ts`. Compiled after it, as webpack compiles
    // the module a page imports first, `name.ts` holds what the analysis of the definition
    // found by searching its readers: a module that starts importing `queries.ts` is a reader
    // it is not told of. `badge.ts` is none of its dependencies, and is among its files.
    await load(options, src('queries.ts'));
    const reader = await load(options, src('name.ts'));
    expect(reader.files).toContain(src('badge.ts'));
    expect(reader.directories).toContain(join(root, 'src'));
    // `badge.ts` reads nothing any other module decides.
    const plain = await load(options, src('badge.ts'));
    expect(plain.files).not.toContain(src('name.ts'));
    expect(plain.directories).toEqual([]);
  });
});
