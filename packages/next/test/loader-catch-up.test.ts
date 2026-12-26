/**
 * What a loader worker's session sees of files another process (the editor, a git checkout)
 * deleted and wrote back between two of its calls: it looks at the project's files at each call
 * (`catchUp`), and must compile against the project as it is now. A failed call is kept by
 * Turbopack until the module itself changes, so a project that lost its generated schema module
 * gets it back rather than failing. Called as Turbopack calls the loader in a worker that
 * compiles on its own, on the Vite plugin's test project.
 */
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import tactiqlLoader, { type LoaderOptions } from '../src/loader.ts';
import { closeSessions, sessionCount } from '../src/session-host.ts';
import { linkRuntime } from '../../compiler/test/projectRuntime.ts';
import { addManifestConflict } from '../../compiler/test/manifestConflict.ts';

// Sessions in this process, where the test sees them: the shared compiler process has its own test (shared-compiler.test.ts).
process.env.TACTIQL_NEXT_SHARED_COMPILER = '0';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-loader-catch-up-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Runs the loader on a module as a Turbopack worker does: its code or the error it fails with, and what it told Turbopack to watch. */
function load(
  options: LoaderOptions,
  file: string,
  mode: 'development' | 'production' = 'development',
): Promise<{ code?: string; error?: string; files: string[]; directories: string[]; warnings: string[] }> {
  const files: string[] = [];
  const directories: string[] = [];
  const warnings: string[] = [];
  return new Promise((resolve) => {
    tactiqlLoader.call(
      {
        resourcePath: file,
        mode,
        getOptions: () => options,
        async: () => (error, code) =>
          resolve({
            ...(error ? { error: error.message } : { code: code! }),
            files: [...new Set(files)].sort(),
            directories: [...new Set(directories)].sort(),
            warnings,
          }),
        addDependency: (dependency) => void files.push(dependency),
        addContextDependency: (directory) => void directories.push(directory),
        emitWarning: (warning) => void warnings.push(warning.message),
      },
      readFileSync(file, 'utf8'),
    );
  });
}

it(
  'next build fails if two unbundled modules prevent writing the persisted manifest',
  async () => {
    const root = join(scratch, 'conflict');
    cpSync(join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture'), root, { recursive: true });
    linkRuntime(root);
    const options: LoaderOptions = {
      root,
      config: { schema: 'schema.graphql', persisted: true },
      buildManifest: 'build/operations.json',
    };
    const file = join(root, 'src', 'queries.ts');
    const conflict = addManifestConflict(root);
    try {
      const failed = await load(options, file, 'production');
      expect(failed.error).toContain('a_list_PageQuery');
      // The dev server sends documents and can still serve unrelated routes.
      expect((await load(options, file)).error).toBeUndefined();
      rmSync(conflict);
      expect((await load(options, file, 'production')).error).toBeUndefined();
      const text = readFileSync(join(root, 'build', 'operations.json'), 'utf8');
      expect(text).toContain('queries_viewerQuery');
      expect(text).toContain('a_list_PageQuery');
      expect(readFileSync(join(root, 'persisted-operations.json'), 'utf8')).toBe(text);
    } finally {
      await closeSessions();
    }
  },
  compileLimit(1),
);

describe('next dev: a worker compiling on its own', () => {
  it(
    'removes the last operation from the manifest when its module stops making a query',
    async () => {
      const root = join(scratch, 'last-query');
      cpSync(join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture'), root, { recursive: true });
      linkRuntime(root);
      rmSync(join(root, 'src'), { recursive: true });
      mkdirSync(join(root, 'src'));
      const options: LoaderOptions = {
        root,
        config: { schema: 'schema.graphql', persisted: true },
        buildManifest: 'build/operations.json',
      };
      const file = join(root, 'src', 'queries.ts');
      const manifest = join(root, 'build', 'operations.json');
      const source = `import { defineQuery } from './graphql';
export const viewer = defineQuery((query) => query.viewer?.name);`;
      writeFileSync(file, source);
      try {
        expect((await load(options, file)).error).toBeUndefined();
        const current = readFileSync(manifest, 'utf8');
        expect(current).toContain('queries_viewerQuery');
        writeFileSync(file, "export const viewer = 'offline';");
        expect((await load(options, file)).error).toBeUndefined();
        expect(JSON.parse(readFileSync(manifest, 'utf8'))).toEqual({});
        writeFileSync(file, source);
        expect((await load(options, file)).error).toBeUndefined();
        expect(readFileSync(manifest, 'utf8')).toBe(current);
      } finally {
        await closeSessions();
      }
    },
    compileLimit(1),
  );

  it(
    'retries a failed manifest write and restores the manifest after the output directory was cleaned',
    async () => {
      const root = join(scratch, 'manifest');
      cpSync(join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture'), root, { recursive: true });
      linkRuntime(root);
      const options: LoaderOptions = {
        root,
        config: { schema: 'schema.graphql', persisted: true },
        buildManifest: 'build/operations.json',
      };
      const file = join(root, 'src', 'queries.ts');
      const output = join(root, 'build');
      const manifest = join(output, 'operations.json');
      mkdirSync(manifest, { recursive: true });
      try {
        // The output is a directory. Another call for the same document must fail too.
        for (let attempt = 0; attempt < 2; attempt++) {
          expect((await load(options, file)).error).toContain('operations.json');
        }
        expect(readdirSync(output)).toEqual(['operations.json']);
        rmSync(manifest, { recursive: true });
        expect((await load(options, file)).error).toBeUndefined();
        const current = readFileSync(manifest, 'utf8');
        expect(current).toContain('queries_viewerQuery');
        rmSync(output, { recursive: true });
        expect((await load(options, file)).error).toBeUndefined();
        expect(readFileSync(manifest, 'utf8')).toBe(current);
      } finally {
        await closeSessions();
      }
    },
    compileLimit(1),
  );

  it(
    'reloads a config helper outside the TypeScript project, including one that appears after the config edit',
    async () => {
      const root = join(scratch, 'new-config');
      cpSync(join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture'), root, { recursive: true });
      linkRuntime(root);
      const options: LoaderOptions = { root, config: 'tactiql.config.mjs' };
      const file = join(root, 'src', 'queries.ts');
      const config = join(root, 'tactiql.config.mjs');
      const settings = join(root, 'settings.mjs');
      writeFileSync(config, "export default { schema: 'schema.graphql' };");
      try {
        const before = await load(options, file);
        expect(before.code).toContain('queries_viewerQuery');
        writeFileSync(
          config,
          "import keyFields from './settings.mjs'; export default { schema: 'schema.graphql', keyFields };",
        );
        const waiting = await load(options, file);
        expect(waiting.code).toBe(before.code);
        expect(waiting.files).toContain(settings);
        expect(waiting.warnings.join('\n')).toContain('settings.mjs');
        expect(waiting.warnings.join('\n')).toContain('keeping the last config');
        expect((await load(options, file)).warnings).toEqual([]);
        const saved = new Date('2024-01-02T03:04:05Z');
        writeFileSync(settings, 'export default false;\n');
        utimesSync(settings, saved, saved);
        const after = await load(options, file);
        expect(after.code).toContain('queries_viewerQuery');
        expect(after.code).not.toEqual(before.code);
        expect(after.files).toContain(settings);
        writeFileSync(settings, "export default ['id'];");
        utimesSync(settings, saved, saved);
        expect((await load(options, file)).code).toBe(before.code);
      } finally {
        await closeSessions();
      }
    },
    compileLimit(2),
  );

  it(
    'watches the broken schema for every waiting module and starts again once it is fixed',
    async () => {
      const root = join(scratch, 'retry');
      cpSync(join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture'), root, { recursive: true });
      linkRuntime(root);
      const options: LoaderOptions = { root, config: { schema: 'schema.graphql' } };
      const file = join(root, 'src', 'queries.ts');
      const schema = join(root, 'schema.graphql');
      const original = readFileSync(schema);
      writeFileSync(schema, 'type Query {');
      try {
        // Some Turbopack versions also send package code to the loader.
        // Nothing in node_modules should need a working app schema.
        const dependency = join(root, 'node_modules', 'example.js');
        writeFileSync(dependency, 'export const value = 42;');
        expect(await load(options, dependency)).toMatchObject({ code: 'export const value = 42;', files: [] });
        expect(sessionCount(root)).toBe(0);
        for (const result of await Promise.all([load(options, file), load(options, join(root, 'src', 'name.ts'))])) {
          expect(result.error).toContain('Syntax Error');
          expect(result.files).toContain(schema);
        }
        expect(sessionCount(root)).toBe(0);
        writeFileSync(schema, original);
        const retry = await load(options, file);
        expect(retry.error).toBeUndefined();
        expect(retry.code).toContain('queries_viewerQuery');
        expect(sessionCount(root)).toBe(1);

        // When the schema breaks again, the first module sees the edit and
        // the next one sees just the failure. Both need a retry on the fix.
        writeFileSync(schema, 'type Query {');
        for (const module of [file, join(root, 'src', 'name.ts')]) {
          const result = await load(options, module);
          expect(result.error).toContain('Syntax Error');
          expect(result.files).toContain(schema);
        }
        writeFileSync(schema, original);
        expect((await load(options, file)).code).toContain('queries_viewerQuery');
      } finally {
        await closeSessions();
      }
    },
    compileLimit(1),
  );

  it(
    'the generated schema module deleted: the session writes it back as a start writes it, the module compiles as before, and so after it is written back again with the same bytes',
    async () => {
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
      expect(await load(options, queries)).toEqual(before);
      expect(readFileSync(generated)).toEqual(bytes);
      // As an editor's undo or a git checkout writes it.
      rmSync(generated);
      writeFileSync(generated, bytes);
      expect(await load(options, queries)).toEqual(before);
    },
    compileLimit(1),
  );
});
