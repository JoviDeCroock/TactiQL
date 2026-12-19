/**
 * What a loader worker's session sees of files another process (the editor, a git checkout)
 * deleted and wrote back between two of its calls: it looks at the project's files at each call
 * (`catchUp`), and must compile against the project as it is now. A call that fails for the
 * project's sake must tell the bundler what to watch, or the bundler keeps the failure until the
 * module itself changes. Called as Turbopack calls the loader in a worker that compiles on its
 * own, on the Vite plugin's test project.
 */
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-loader-catch-up-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Runs the loader on a module as a Turbopack worker does: its code or the error it fails with, and what it told Turbopack to watch. */
function load(options: LoaderOptions, file: string): Promise<{ code?: string; error?: string; files: string[]; directories: string[] }> {
  const files: string[] = [];
  const directories: string[] = [];
  return new Promise((resolve) => {
    tactiqlLoader.call({
      resourcePath: file,
      mode: 'development',
      getOptions: () => options,
      async: () => (error, code) => resolve({ ...(error ? { error: error.message } : { code: code! }), files: [...new Set(files)].sort(), directories: [...new Set(directories)].sort() }),
      addDependency: (dependency) => void files.push(dependency),
      addContextDependency: (directory) => void directories.push(directory),
      emitWarning: () => {},
    }, readFileSync(file, 'utf8'));
  });
}

describe('next dev: a worker compiling on its own', () => {
  it('the generated schema module deleted: the module that fails for it is watched for its return, and once it is written back, compiles as before', async () => {
    const root = join(scratch, 'project');
    cpSync(join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture'), root, { recursive: true });
    linkRuntime(root);
    const options: LoaderOptions = { root, config: { schema: 'schema.graphql' } };
    const queries = join(root, 'src', 'queries.ts');
    const generated = join(root, 'src', 'graphql.ts');

    const before = await load(options, queries);
    expect(before.error).toBeUndefined();
    const bytes = readFileSync(generated);
    rmSync(generated);
    const gone = await load(options, queries);
    expect(gone.error).toContain(`the generated schema module ${generated} is not part of`);
    // Turbopack runs the loader again only for a change of what the call named.
    expect(gone.files).toContain(generated);
    expect(gone.directories).toContain(join(root, 'src'));
    writeFileSync(generated, bytes);
    expect(await load(options, queries)).toEqual(before);
  }, compileLimit(2));
});
