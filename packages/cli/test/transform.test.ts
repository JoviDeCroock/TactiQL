/** `tactiql transform`: the compiled project written to a directory, checked by tsc. */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { monorepo } from '../../compiler/test/monorepo-world.ts';
import { copyRuntime, linkRuntime } from '../../compiler/test/projectRuntime.ts';
import { here, project, scratch, tactiqlIn } from './cli-run.ts';

describe('tactiql transform', () => {
  it('writes the compiled project with source maps, which tsc compiles', async () => {
    const root = project('transform');
    const { status, json } = await tactiqlIn(root, 'transform', '--out-dir', 'out', '--json');
    expect(status).toBe(0);
    expect(json).toMatchObject({ version: 1, ok: true, diagnostics: [] });
    expect(json.operations.map((operation: { name: string }) => operation.name)).toEqual([
      'app_viewerNameQuery',
      'app_todoLinesQuery',
    ]);
    // The linked runtime's declarations (its real path is outside the root and node_modules) are dependencies too, and its
    // package.json (what of it the runtime publishes, `manifestFiles`); below, the files under the root.
    const under = (path: string) => !path.startsWith('..') && !isAbsolute(path);
    const runtime = realpathSync(join(root, 'node_modules', '@tactiql', 'runtime'));
    const outside = json.files.flatMap(({ dependencies }: { dependencies: string[] }) =>
      dependencies.filter((path) => !under(path)),
    );
    expect(outside.length).toBeGreaterThan(0);
    expect(
      outside.filter(
        (path: string) =>
          !(
            resolve(root, path).startsWith(`${runtime}/`) &&
            (/\.d\.[cm]?ts$/.test(path) || resolve(root, path) === join(runtime, 'package.json'))
          ),
      ),
    ).toEqual([]);
    expect(
      json.files.map((file: { dependencies: string[] }) => ({
        ...file,
        dependencies: file.dependencies.filter(under),
      })),
    ).toEqual(
      expect.arrayContaining([
        // `connect(client).query()` asked the project for every member named `query`: the generated testing module writes one.
        {
          file: 'src/app.ts',
          compiled: true,
          dependencies: [
            'schema.graphql',
            'src/graphql.testing.ts',
            'src/graphql.ts',
            'src/todo.ts',
            'tactiql.config.json',
            'tsconfig.json',
          ],
          dependents: [],
          output: 'out/src/app.ts',
          map: 'out/src/app.ts.map',
        },
        {
          file: 'src/todo.ts',
          compiled: false,
          dependencies: ['schema.graphql', 'src/graphql.ts', 'tactiql.config.json', 'tsconfig.json'],
          dependents: ['src/app.ts'],
          output: 'out/src/todo.ts',
        },
        { file: 'src/graphql.ts', compiled: false, dependencies: [], dependents: [], output: 'out/src/graphql.ts' },
      ]),
    );
    // The linked runtime's declarations are the package's: none is written, and every module stays at its path under the root.
    expect(
      json.files.filter(
        (file: { file: string; output: string }) =>
          !file.file.startsWith('src/') || !file.output.startsWith('out/src/'),
      ),
    ).toEqual([]);
    const compiled = readFileSync(join(root, 'out', 'src', 'app.ts'), 'utf8');
    expect(compiled.split('\n')[0]).toBe('// @ts-nocheck: compiled by tactiql; type-check the sources instead');
    expect(compiled).toContain('startQuery($tactiql_app_todoLinesQuery, { limit: limit })');
    expect(JSON.parse(readFileSync(join(root, 'out', 'src', 'app.ts.map'), 'utf8'))).toMatchObject({
      file: 'app.ts',
      sources: ['../../src/app.ts'],
    });

    // A plain tsc pipeline compiles the output.
    writeFileSync(
      join(root, 'out', 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'es2022',
          module: 'esnext',
          moduleResolution: 'bundler',
          strict: true,
          skipLibCheck: true,
          rootDir: 'src',
          outDir: 'js',
        },
        include: ['src'],
      }),
    );
    mkdirSync(join(root, 'out', 'node_modules', '@tactiql'), { recursive: true });
    symlinkSync(join(here, '..', '..', 'runtime'), join(root, 'out', 'node_modules', '@tactiql', 'runtime'));
    const tsc = spawnSync(
      process.execPath,
      [join(here, '..', '..', '..', 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(root, 'out')],
      { encoding: 'utf8' },
    );
    expect(tsc.stdout + tsc.stderr).toBe('');
    expect(tsc.status).toBe(0);
    expect(readFileSync(join(root, 'out', 'js', 'app.js'), 'utf8')).toContain(
      'startQuery($tactiql_app_todoLinesQuery, { limit: limit })',
    );
  });

  it('--json lists what each output depends on, and the modules whose output reads of a module are part of', async () => {
    const root = join(scratch, 'transform-dependencies');
    cpSync(join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture'), root, { recursive: true });
    linkRuntime(root);
    const { status, json } = await tactiqlIn(
      root,
      'transform',
      'src/queries.ts',
      'src/card.ts',
      'src/contact.ts',
      'src/badge.ts',
      '--out-dir',
      'out',
      '--json',
    );
    expect(status).toBe(0);
    // The linked runtime's declarations (its real path is outside the root and node_modules), and its package.json, are dependencies too: a
    // new build of it compiles the modules again. Below, the files under the root.
    const files: { file: string; dependencies: string[]; dependents: string[] }[] = json.files;
    const under = (path: string) => !path.startsWith('..') && !isAbsolute(path);
    const runtime = realpathSync(join(root, 'node_modules', '@tactiql', 'runtime'));
    const outside = files.flatMap(({ dependencies }) => dependencies.filter((path) => !under(path)));
    expect(outside.length).toBeGreaterThan(0);
    expect(
      outside.filter(
        (path) =>
          !(
            resolve(root, path).startsWith(`${runtime}/`) &&
            (/\.d\.[cm]?ts$/.test(path) || resolve(root, path) === join(runtime, 'package.json'))
          ),
      ),
    ).toEqual([]);
    expect(
      files.map(({ file, dependencies, dependents }) => ({
        file,
        dependencies: dependencies.filter(under),
        dependents,
      })),
    ).toEqual([
      // The definition holds what its readers read; the parent, its child's fragment. Every
      // output depends on the config, the schema, the generated module, the tsconfig and what it imports.
      // Its readers' output depends on it too, and the specs that run it.
      // The parent's `connect(client).query()` asked the project for every member named `query`:
      // it depends on the module writing one (the generated testing module), and on any that starts to.
      {
        file: 'src/queries.ts',
        dependencies: [
          'schema.graphql',
          'src/contact.ts',
          'src/graphql.ts',
          'src/name.ts',
          'src/settings.ts',
          'tactiql.config.ts',
          'tsconfig.json',
        ],
        dependents: ['src/contact.ts', 'src/name.spec.ts', 'src/name.ts', 'src/reads.spec.ts', 'src/settings.ts'],
      },
      {
        file: 'src/card.ts',
        dependencies: [
          'schema.graphql',
          'src/badge.ts',
          'src/graphql.testing.ts',
          'src/graphql.ts',
          'tactiql.config.ts',
          'tsconfig.json',
        ],
        dependents: ['src/reads.spec.ts'],
      },
      // A reader: when it changes, the definition is transformed again, also before it lists
      // it; and what used the definition's analysis (its other readers) depends on it too.
      {
        file: 'src/contact.ts',
        dependencies: [
          'schema.graphql',
          'src/graphql.ts',
          'src/name.ts',
          'src/queries.ts',
          'src/settings.ts',
          'tactiql.config.ts',
          'tsconfig.json',
        ],
        dependents: ['src/name.spec.ts', 'src/name.ts', 'src/queries.ts', 'src/reads.spec.ts', 'src/settings.ts'],
      },
      // A child: its parent.
      {
        file: 'src/badge.ts',
        dependencies: ['schema.graphql', 'src/graphql.ts', 'tactiql.config.ts', 'tsconfig.json'],
        dependents: ['src/card.ts', 'src/reads.spec.ts'],
      },
    ]);
  });

  it("compiles a monorepo's shared package outside the root, written by its path from the directory above both", async () => {
    const root = monorepo();
    const app = join(root, 'apps', 'web');
    expect((await tactiqlIn(app, 'codegen')).status).toBe(0);
    const one = await tactiqlIn(app, 'transform', '../../packages/ui/src/TodoCard.tsx', '--stdout');
    expect(one.stderr).toBe('');
    expect(one.status).toBe(0);
    // Its reads are the query's fragment; with no argument to key, the module is written as it is.
    expect(one.stdout).toContain('export function TodoCard({ todo }: { todo: Todo })');
    const all = await tactiqlIn(app, 'transform', '--out-dir', 'out', '--json');
    expect(all.status).toBe(0);
    const files = all.json.files.map((file: { file: string; output: string; compiled: boolean }) => [
      file.file,
      file.output,
      file.compiled,
    ]);
    expect(files).toEqual(
      expect.arrayContaining([
        ['src/Shared.tsx', 'out/apps/web/src/Shared.tsx', true],
        ['../../packages/ui/src/TodoCard.tsx', 'out/packages/ui/src/TodoCard.tsx', false],
      ]),
    );
    expect(existsSync(join(app, 'out', 'packages', 'ui', 'src', 'TodoCard.tsx'))).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  it(
    "in a pnpm workspace whose app links @tactiql/runtime, writes only the app's modules, which tsc compiles, and answers as where the runtime is copied in",
    async () => {
      const fixture = join(here, '..', '..', 'unplugin', 'test', 'fixture');
      const workspace = join(scratch, 'transform-workspace');
      const app = join(workspace, 'apps', 'web');
      const copied = join(scratch, 'transform-copied');
      for (const root of [app, copied]) {
        cpSync(fixture, root, { recursive: true, filter: (file) => !file.endsWith('broken.ts') });
        writeFileSync(join(root, 'tactiql.config.json'), JSON.stringify({ schema: 'schema.graphql' }));
        writeFileSync(
          join(root, 'package.json'),
          JSON.stringify({ name: 'web', private: true, dependencies: { '@tactiql/runtime': 'workspace:*' } }),
        );
        // The app's own declarations, which a module needs: written to the out dir, so tsc over it passes.
        writeFileSync(
          join(root, 'src', 'env.d.ts'),
          "declare module '*.css' {\n  const classes: Record<string, string>;\n  export default classes;\n}\n",
        );
        writeFileSync(join(root, 'src', 'styles.css'), '.todo { color: green; }\n');
        writeFileSync(
          join(root, 'src', 'styled.ts'),
          "import classes from './styles.css';\n\nexport const todoClass: string = classes.todo ?? '';\n",
        );
      }
      // Two packages, the app linking the runtime as pnpm does: node_modules/@tactiql/runtime -> ../../../../packages/runtime,
      // whose real path is outside every node_modules.
      writeFileSync(join(workspace, 'package.json'), JSON.stringify({ name: 'workspace', private: true }));
      writeFileSync(join(workspace, 'pnpm-workspace.yaml'), "packages:\n  - 'apps/*'\n  - 'packages/*'\n");
      mkdirSync(join(workspace, 'packages'));
      symlinkSync(join(here, '..', '..', 'runtime'), join(workspace, 'packages', 'runtime'), 'dir');
      mkdirSync(join(app, 'node_modules', '@tactiql'), { recursive: true });
      symlinkSync(
        join('..', '..', '..', '..', 'packages', 'runtime'),
        join(app, 'node_modules', '@tactiql', 'runtime'),
        'dir',
      );
      // The same app with the runtime's files copied in, as npm installs it.
      copyRuntime(copied);

      const { status, json, stderr } = await tactiqlIn(app, 'transform', '--out-dir', 'out', '--json');
      expect(stderr).toBe('');
      expect(status).toBe(0);
      const files = json.files.map((file: { file: string; output: string }) => [file.file, file.output]);
      expect(files).toEqual(
        expect.arrayContaining([
          ['src/app.ts', 'out/src/app.ts'],
          ['src/todo.ts', 'out/src/todo.ts'],
          ['src/graphql.ts', 'out/src/graphql.ts'],
          ['src/env.d.ts', 'out/src/env.d.ts'],
          ['src/styled.ts', 'out/src/styled.ts'],
        ]),
      );
      // Nothing of the linked runtime: every file is the app's, at its path under the root.
      expect(
        files.filter(([file, output]: string[]) => !file!.startsWith('src/') || !output!.startsWith('out/src/')),
      ).toEqual([]);
      // A declaration file is named: the app's own is written, the linked runtime's is refused.
      expect((await tactiqlIn(app, 'transform', 'src/env.d.ts', '--out-dir', 'one')).status).toBe(0);
      expect(readFileSync(join(app, 'one', 'src', 'env.d.ts'), 'utf8')).toContain("declare module '*.css'");
      const refused = await tactiqlIn(
        app,
        'transform',
        'node_modules/@tactiql/runtime/dist/index.d.ts',
        '--out-dir',
        'one',
      );
      expect(refused.status).toBe(2);
      expect(refused.stderr).toContain('is a declaration file of a package or outside the project root');
      // A plain tsc pipeline compiles the output, the runtime resolved through the app's link.
      writeFileSync(
        join(app, 'out', 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            target: 'es2022',
            module: 'esnext',
            moduleResolution: 'bundler',
            strict: true,
            skipLibCheck: true,
            rootDir: 'src',
            outDir: 'js',
          },
          include: ['src'],
        }),
      );
      const tsc = spawnSync(
        process.execPath,
        [join(here, '..', '..', '..', 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(app, 'out')],
        { encoding: 'utf8' },
      );
      expect(tsc.stdout + tsc.stderr).toBe('');
      expect(tsc.status).toBe(0);
      // Because of the app's env.d.ts: without it, tsc cannot type the import of styles.css.
      rmSync(join(app, 'out', 'src', 'env.d.ts'));
      const without = spawnSync(
        process.execPath,
        [join(here, '..', '..', '..', 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(app, 'out')],
        { encoding: 'utf8' },
      );
      expect(without.stdout + without.stderr).toContain('styles.css');
      expect(without.status).not.toBe(0);

      // check and print answer the same in both layouts.
      const answers = async (root: string) => {
        const check = await tactiqlIn(root, 'check', '--json');
        const print = await tactiqlIn(root, 'print', 'src/app.ts', '--json');
        return {
          check: [check.status, check.json.diagnostics, check.json.operations],
          print: [print.status, print.json.operations, print.json.fragments],
        };
      };
      const linked = await answers(app);
      expect(linked.check[0]).toBe(0);
      expect(linked).toEqual(await answers(copied));
    },
    compileLimit(6),
  );

  it('prints one module with --stdout; writes nothing when there are errors', async () => {
    const root = project('transform-stdout', { schema: 'schema.graphql', persisted: { stripDocuments: true } }, true);
    const printed = await tactiqlIn(root, 'transform', 'src/app.ts', '--stdout');
    expect(printed.status).toBe(0);
    expect(printed.stdout).toMatch(/^\/\/ @ts-nocheck/);
    expect(printed.stdout).toContain('"id":');
    expect(printed.stdout).not.toContain('"document":');
    const broken = await tactiqlIn(root, 'transform', 'src/broken.ts', '--out-dir', 'out', '--json');
    expect(broken.status).toBe(1);
    expect(broken.json.diagnostics.map((diagnostic: { code: string }) => diagnostic.code)).toEqual(['TACTIQL1003']);
    expect(existsSync(join(root, 'out'))).toBe(false);
    expect((await tactiqlIn(root, 'transform', 'src/app.ts')).status).toBe(2);
    expect((await tactiqlIn(root, 'transform', '--stdout')).status).toBe(2);
  });
});
