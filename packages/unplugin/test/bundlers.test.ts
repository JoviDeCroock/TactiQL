import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { rolldown } from 'rolldown';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { BuildSession } from '@tactiql/compiler';
import { compileLimit } from '../../../vitest.shared.ts';
import tactiqlEsbuild from '../src/esbuild.ts';
import { tactiql } from '../src/index.ts';
import tactiqlRolldown from '../src/rolldown.ts';
import { linkRuntime } from '../../compiler/test/projectRuntime.ts';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-unplugin-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A copy of the fixture project: builds generate its schema module and write into it. */
function project(name: string): string {
  const root = join(scratch, name);
  cpSync(join(here, 'fixture'), root, { recursive: true });
  linkRuntime(root);
  return root;
}

/** The operations compiled into a bundle, by the name of their constant. */
function artifacts(
  code: string,
): Record<string, { kind: string; name: string; id: string; document?: string; typenames?: string[] }> {
  const found: Record<string, never> = {};
  for (const [, name, json] of code.matchAll(/(?:const|var) (\$tactiql_\w+) = (\{[\s\S]*?\});/g))
    found[name!] = JSON.parse(json!) as never;
  return found;
}

describe('esbuild', () => {
  it('compiles the project and writes the manifest; strips documents in a production build', async () => {
    const root = project('esbuild');
    const build = (production: boolean) =>
      esbuild.build({
        absWorkingDir: root,
        entryPoints: ['src/app.ts'],
        bundle: true,
        format: 'esm',
        outdir: 'dist',
        external: ['@tactiql/runtime', '@tactiql/runtime/*'],
        ...(production ? { define: { 'process.env.NODE_ENV': '"production"' } } : {}),
        plugins: [
          tactiqlEsbuild({
            config: {
              schema: 'schema.graphql',
              persisted: { manifest: 'dist/operations.json', stripDocuments: 'production' },
            },
          }),
        ],
        logLevel: 'silent',
      });

    await build(false);
    const code = readFileSync(join(root, 'dist', 'app.js'), 'utf8');
    // `startQuery()` got its operation and variables; the fragment of `describeTodo` is spread.
    const compiled = artifacts(code);
    expect(Object.keys(compiled)).toEqual(['$tactiql_app_viewerNameQuery', '$tactiql_app_todoLinesQuery']);
    expect(compiled.$tactiql_app_todoLinesQuery).toMatchObject({
      kind: 'query',
      id: expect.stringMatching(/^[0-9a-f]{64}$/),
      typenames: ['Todo'],
    });
    expect(compiled.$tactiql_app_todoLinesQuery!.document).toMatchInlineSnapshot(`
      "query app_todoLinesQuery($limit: Int) {
        todos_10fafee0: todos(limit: $limit) {
          __typename
          id
          ...todo_describeTodo_todo
        }
      }
      fragment todo_describeTodo_todo on Todo {
        __typename
        id
        text
      }"
    `);
    expect(code).toContain('startQuery($tactiql_app_viewerNameQuery)');
    expect(code).toContain('startQuery($tactiql_app_todoLinesQuery, { limit })');
    // Field calls read the aliased response key.
    expect(code).toContain('query.todos_10fafee0.map(');
    const manifest = JSON.parse(readFileSync(join(root, 'dist', 'operations.json'), 'utf8'));
    expect(manifest).toEqual({
      [compiled.$tactiql_app_viewerNameQuery!.id]: compiled.$tactiql_app_viewerNameQuery!.document,
      [compiled.$tactiql_app_todoLinesQuery!.id]: compiled.$tactiql_app_todoLinesQuery!.document,
    });

    await build(true);
    const stripped = artifacts(readFileSync(join(root, 'dist', 'app.js'), 'utf8'));
    expect(stripped.$tactiql_app_todoLinesQuery).toEqual({
      ...compiled.$tactiql_app_todoLinesQuery,
      document: undefined,
      // The root fields, which the client matches errors by, stay without the document.
      fields: 'todos_10fafee0: todos(limit: $limit)',
    });
    expect(Object.values(stripped).some((artifact) => 'document' in artifact)).toBe(false);
  });

  it('fails the build with the diagnostic, its position and code frame', async () => {
    const root = project('esbuild-errors');
    const result = esbuild.build({
      absWorkingDir: root,
      entryPoints: ['src/broken.ts'],
      bundle: true,
      write: false,
      external: ['@tactiql/runtime', '@tactiql/runtime/*'],
      plugins: [
        tactiqlEsbuild({ config: { schema: 'schema.graphql', persisted: { manifest: 'dist/operations.json' } } }),
      ],
      logLevel: 'silent',
    });
    const failure = await result.then(
      () => undefined,
      (error: esbuild.BuildFailure) => error,
    );
    expect(failure?.errors).toHaveLength(1);
    const [error] = failure!.errors;
    expect(error!.text).toContain('TACTIQL1003: Arguments of "todos" must be an object literal');
    expect(error!.text).toContain('5 |   return query.todos(args).map((todo) => todo.text);');
    expect(error!.location).toMatchObject({ file: 'src/broken.ts', line: 5, column: 21 });
    // One mistake, one error: the reads of what it returns are not reported again.
    expect(error!.text).not.toContain('TACTIQL1001');
    expect(existsSync(join(root, 'dist', 'operations.json'))).toBe(false);
  });
});

describe('reads that end in no query (TACTIQL1020), which only the whole project tells', () => {
  /** `lost.ts` hands `line` to a wrapper that calls it through a rest parameter: nothing hands it the todo. */
  const lost = (name: string) => {
    const root = project(name);
    writeFileSync(
      join(root, 'src', 'lost.ts'),
      "import { startQuery, type Todo } from './graphql.ts';\n" +
        'const later = <A extends unknown[]>(run: (...args: A) => string) => (...args: A) => run(...args);\n' +
        'const line = later((todo: Todo) => `${todo.text}!`);\n' +
        'export const lines = () => startQuery().todos({ limit: 1 }).map((todo) => line(todo));\n',
    );
    writeFileSync(join(root, 'src', 'entry.ts'), "export { lines } from './lost.ts';\nexport * from './app.ts';\n");
    return root;
  };
  const config = { schema: 'schema.graphql' };

  it('fail a production build with esbuild, and are left to the runtime in development', async () => {
    const root = lost('esbuild-lost');
    const build = (mode: string, entry = 'src/entry.ts') =>
      esbuild
        .build({
          absWorkingDir: root,
          entryPoints: [entry],
          bundle: true,
          write: false,
          external: ['@tactiql/runtime', '@tactiql/runtime/*'],
          define: { 'process.env.NODE_ENV': `"${mode}"` },
          plugins: [tactiqlEsbuild({ config })],
          logLevel: 'silent',
        })
        .then(
          () => [],
          (error: esbuild.BuildFailure) => error.errors,
        );
    const errors = await build('production');
    expect(errors.map((error) => error.text.split(':')[0])).toEqual([expect.stringContaining('TACTIQL1020')]);
    expect(errors[0]!.location).toMatchObject({ file: 'src/lost.ts', line: 3 });
    expect(await build('development')).toEqual([]);
    // A module that is not in the bundle does not fail it.
    expect(await build('production', 'src/app.ts')).toEqual([]);
  });

  it('fail a production build with Rolldown', async () => {
    const root = lost('rolldown-lost');
    const failure = await rolldown({
      cwd: root,
      input: join(root, 'src', 'entry.ts'),
      external: [/^@tactiql\/runtime/],
      plugins: [tactiqlRolldown({ root, production: true, config })],
    })
      .then(async (bundle) => {
        try {
          await bundle.generate({});
        } finally {
          await bundle.close();
        }
      })
      .then(
        () => undefined,
        (error: Error) => error,
      );
    expect(failure?.message).toContain('TACTIQL1020');
  });
});

describe('rolldown', () => {
  it('compiles the project and emits the manifest into the output when it is inside it', async () => {
    const root = project('rolldown');
    const bundle = await rolldown({
      cwd: root,
      input: join(root, 'src', 'app.ts'),
      external: [/^@tactiql\/runtime/],
      plugins: [
        tactiqlRolldown({
          root,
          config: { schema: 'schema.graphql', persisted: { manifest: 'dist/persisted/operations.json' } },
        }),
      ],
    });
    const { output } = await bundle.write({ dir: join(root, 'dist'), format: 'esm' });
    await bundle.close();
    const chunk = output.find((file) => file.type === 'chunk')!;
    expect(Object.keys(artifacts(chunk.code))).toEqual(['$tactiql_app_viewerNameQuery', '$tactiql_app_todoLinesQuery']);
    expect(chunk.code).toContain('startQuery($tactiql_app_todoLinesQuery, { limit })');
    const asset = output.find((file) => file.type === 'asset')!;
    expect(asset.fileName).toBe('persisted/operations.json');
    expect(
      Object.keys(JSON.parse(readFileSync(join(root, 'dist', 'persisted', 'operations.json'), 'utf8'))),
    ).toHaveLength(2);
  });

  it('writes a manifest outside the output to its path, and fails on diagnostics', async () => {
    const root = project('rolldown-outside');
    const plugins = () => [
      tactiqlRolldown({
        root,
        config: { schema: 'schema.graphql', persisted: { manifest: 'server/operations.json' } },
      }),
    ];
    const bundle = await rolldown({
      cwd: root,
      input: join(root, 'src', 'app.ts'),
      external: [/^@tactiql\/runtime/],
      plugins: plugins(),
    });
    const { output } = await bundle.write({ dir: join(root, 'dist'), format: 'esm' });
    await bundle.close();
    expect(output.filter((file) => file.type === 'asset')).toEqual([]);
    expect(readdirSync(join(root, 'server'))).toEqual(['operations.json']);

    const failure = await rolldown({
      cwd: root,
      input: join(root, 'src', 'broken.ts'),
      external: [/^@tactiql\/runtime/],
      plugins: plugins(),
    })
      .then(async (broken) => {
        await broken.generate({ format: 'esm' });
      })
      .then(
        () => undefined,
        (error: Error) => error,
      );
    expect(failure?.message).toContain('TACTIQL1003: Arguments of "todos" must be an object literal');
  });
});

describe('webpack and Rspack', () => {
  it(
    'the compilers sharing a webpack session start it together and can retry a failed start',
    async () => {
      const root = project('retry');
      const schema = join(root, 'schema.graphql');
      const original = readFileSync(schema);
      const session = new BuildSession({ config: { schema: 'schema.graphql' } });
      const start = vi.spyOn(session, 'start');
      const compiler = () =>
        tactiql.raw({ root, session }, { framework: 'webpack' }) as unknown as {
          buildStart(this: object): Promise<void>;
        };
      const client = compiler();
      const server = compiler();
      const watched = [new Set<string>(), new Set<string>()];
      const build = () =>
        Promise.all(
          [client, server].map((plugin, index) =>
            plugin.buildStart.call({
              addWatchFile(file: string) {
                watched[index]!.add(file);
              },
            }),
          ),
        );
      try {
        writeFileSync(schema, 'type Query {');
        await expect(build()).rejects.toThrow('Syntax Error');
        expect(start).toHaveBeenCalledTimes(1);
        for (const files of watched) expect(files.has(schema)).toBe(true);
        writeFileSync(schema, original);
        await build();
        expect(start).toHaveBeenCalledTimes(2);
        expect(session.compiler?.check().operations.length).toBeGreaterThan(0);
      } finally {
        session.close();
      }
    },
    compileLimit(1),
  );

  // The transform alone, with the context their loaders give it (unplugin's `addWatchFile` is
  // the loader's `addDependency`); webpack.test.ts runs the compilers themselves, Rspack's too.
  // The plugin treats the two alike (one `webpack` hook, one `cacheable(false)` condition): the
  // model runs as webpack only.
  for (const framework of ['webpack'] as const) {
    it(`${framework}: a module depends on the modules and schema its output does; one with operations, or that a module it does not know of can change, is not cached`, async () => {
      const root = join(scratch, `${framework}-cache`);
      cpSync(join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture'), root, { recursive: true });
      linkRuntime(root);
      const plugin = tactiql.raw({ config: { schema: 'schema.graphql' } }, { framework }) as unknown as {
        buildStart(this: object): Promise<void>;
        transform: { handler(this: object, code: string, id: string): unknown };
      } & Record<typeof framework, (compiler: object) => void>;
      // The compiler's hooks the plugin taps: `done` ends the session after a build.
      const taps = new Map<string, () => void>();
      const hook = (name: string) => ({ tap: (_: string, fn: () => void) => void taps.set(name, fn) });
      plugin[framework]({
        context: root,
        options: { mode: 'development' },
        hooks: { afterEmit: hook('afterEmit'), done: hook('done'), watchClose: hook('watchClose') },
      });
      await plugin.buildStart.call({ addWatchFile() {} });
      // What outside the root an output depends on: the linked runtime's declarations (its real path is outside
      // node_modules), so a watcher compiles again when a new build of the runtime changes them, and its package.json,
      // which says what of it the runtime publishes (`manifestFiles`).
      const outside: string[] = [];
      const transform = (file: string) => {
        const id = join(root, 'src', file);
        const loader = { dependencies: [] as string[], cacheable: [] as boolean[] };
        const context = {
          addWatchFile: (dependency: string) => loader.dependencies.push(dependency),
          getNativeBuildContext: () => ({
            framework,
            loaderContext: { cacheable: (flag: boolean) => loader.cacheable.push(flag) },
          }),
          error: (error: unknown) => {
            throw error;
          },
          warn() {},
        };
        plugin.transform.handler.call(context, readFileSync(id, 'utf8'), id);
        outside.push(...loader.dependencies.filter((file) => !file.startsWith(`${root}/`)));
        return {
          dependencies: loader.dependencies
            .filter((file) => file.startsWith(`${root}/`))
            .map((file) => file.slice(root.length + 1))
            .sort(),
          cacheable: loader.cacheable,
        };
      };
      try {
        // Every output depends on the schema, the generated module and the tsconfig, and on
        // what the checker says about the modules it imports.
        const always = ['schema.graphql', 'src/graphql.ts', 'tsconfig.json'];
        // The definition: its readers, and the modules importing it (a new reader is one).
        expect(transform('queries.ts')).toEqual({
          dependencies: [
            ...always,
            'src/contact.ts',
            'src/name.spec.ts',
            'src/name.ts',
            'src/reads.spec.ts',
            'src/settings.ts',
          ].sort(),
          cacheable: [false],
        });
        // The parent: its child, the modules importing it, and those writing a member named
        // `query` (its `connect(client).query()` asked the project for each: the generated testing module).
        expect(transform('card.ts')).toEqual({
          dependencies: [...always, 'src/badge.ts', 'src/graphql.testing.ts', 'src/reads.spec.ts'].sort(),
          cacheable: [false],
        });
        // A reader holds no operation: the modules it imports, what the analysis of the
        // definition it reads used (the definition's other readers), and the modules
        // importing the definition, whose readers that analysis searched. A module that
        // starts importing the definition is none of them yet: it is not cached either.
        expect(transform('name.ts')).toEqual({
          dependencies: [
            ...always,
            'src/contact.ts',
            'src/name.spec.ts',
            'src/queries.ts',
            'src/reads.spec.ts',
            'src/settings.ts',
          ].sort(),
          cacheable: [false],
        });
        expect(transform('badge.ts')).toEqual({ dependencies: always, cacheable: [] });
        const runtime = realpathSync(join(root, 'node_modules', '@tactiql', 'runtime'));
        expect(outside.length).toBeGreaterThan(0);
        expect(outside).toContain(join(runtime, 'package.json'));
        expect(
          outside.filter(
            (file) =>
              !(
                file.startsWith(`${runtime}/`) &&
                (/\.d\.[cm]?ts$/.test(file) || file === join(runtime, 'package.json'))
              ),
          ),
        ).toEqual([]);
      } finally {
        taps.get('done')!();
      }
    });

    // A module the watcher never reported (one it does not watch, or an event it lost): the
    // next compilation, whatever starts it, has its reads. Each compilation's `make` runs
    // `buildStart`, which compares the project's files with those the session knows, and
    // the definition's module is not cacheable, so webpack and Rspack transform it again.
    it(`${framework}: a module the watcher never reported is in the next compilation`, async () => {
      const root = join(scratch, `${framework}-unreported`);
      cpSync(join(here, '..', '..', 'vite-plugin', 'test', 'vitest-fixture'), root, { recursive: true });
      linkRuntime(root);
      const plugin = tactiql.raw({ config: { schema: 'schema.graphql' } }, { framework }) as unknown as {
        buildStart(this: object): Promise<void>;
        watchChange(id: string, change: { event: 'create' | 'update' | 'delete' }): void;
        transform: { handler(this: object, code: string, id: string): { code: string } | undefined };
      } & Record<typeof framework, (compiler: object) => void>;
      const taps = new Map<string, () => void>();
      const hook = (name: string) => ({ tap: (_: string, fn: () => void) => void taps.set(name, fn) });
      plugin[framework]({
        context: root,
        options: { mode: 'development' },
        hooks: { afterEmit: hook('afterEmit'), done: hook('done'), watchClose: hook('watchClose') },
      });
      const context = {
        addWatchFile() {},
        getNativeBuildContext: () => ({ framework, loaderContext: { cacheable() {} } }),
        error: (error: unknown) => {
          throw error;
        },
        warn() {},
      };
      const document = () => {
        const id = join(root, 'src', 'queries.ts');
        return plugin.transform.handler.call(context, readFileSync(id, 'utf8'), id)?.code ?? '';
      };
      try {
        await plugin.buildStart.call(context);
        expect(document()).not.toMatch(/\bhandle\b/);
        writeFileSync(
          join(root, 'src', 'handle.ts'),
          readFileSync(join(root, 'src', 'name.ts'), 'utf8')
            .replace('viewerName', 'viewerHandle')
            .replace('user?.name', 'user?.handle'),
        );
        // A compilation started by an edit of another module: unplugin reports the files
        // webpack says were modified, then starts the build.
        const badge = join(root, 'src', 'badge.ts');
        writeFileSync(badge, `${readFileSync(badge, 'utf8')}\n// edited\n`);
        plugin.watchChange(badge, { event: 'update' });
        await plugin.buildStart.call(context);
        expect(document()).toMatch(/\bhandle\b/);
      } finally {
        taps.get('done')!();
      }
    });
  }
});
