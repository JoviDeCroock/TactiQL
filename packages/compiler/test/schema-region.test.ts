/**
 * A check of the project analyses only the modules schema data can be in (`Compiler.schemaModules`). Leaving a module
 * out must never change what the check says: each project here is checked twice, once with every module analysed.
 */
import { copyFileSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { CallerIndex } from '../src/project/callers.ts';
import { Compiler, resolveConfig, snapshotOf, type BackendName } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

const scratch = join(dirname(fileURLToPath(import.meta.url)), '.scratch', `region-${process.pid}`);
mkdirSync(scratch, { recursive: true });
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

const SCHEMA = `type Query { todos: [Todo!]! viewer: User }
type Todo { id: ID! title: String! secret: String! author: User! }
type User { id: ID! name: String! }
`;
const COMPILER_OPTIONS = {
  target: 'es2022',
  module: 'esnext',
  moduleResolution: 'bundler',
  strict: true,
  jsx: 'react-jsx',
  skipLibCheck: true,
  lib: ['es2022', 'dom'],
  noEmit: true,
};

let made = 0;
function project(files: Record<string, string>): string {
  const root = join(realpathSync(scratch), `p${made++}`);
  const all = {
    'schema.graphql': SCHEMA,
    'tsconfig.json': JSON.stringify({ compilerOptions: COMPILER_OPTIONS, include: ['src'] }),
    ...files,
  };
  for (const [name, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
  return root;
}

const create = (root: string, backend: BackendName) =>
  Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
/** Everything a check says, and the snapshot it makes. */
const said = (compiler: Compiler) => {
  const { diagnostics, operations, manifest, unsent } = compiler.check();
  return {
    diagnostics,
    documents: operations.map(({ name, file, document }) => ({ name, file, document })),
    manifest,
    unsent,
    snapshot: snapshotOf(compiler, operations),
  };
};
/** The names of the modules analysed whole. */
const analysed = (compiler: Compiler) =>
  compiler
    .sourceFiles()
    .filter(
      (file) => (compiler as unknown as { analyses: Map<string, { ran: boolean } | null> }).analyses.get(file)?.ran,
    )
    .map((file) => file.slice(compiler.config.root.length + 5));
/** What `run` gives with every module analysed. */
async function everyModule<T>(run: () => Promise<T>): Promise<T> {
  const spy = vi.spyOn(CallerIndex.prototype, 'schemaRegion').mockReturnValue(undefined);
  try {
    return await run();
  } finally {
    spy.mockRestore();
  }
}

/**
 * Ways a module that imports nothing of the schema gets schema data all the same: `Screen` hands a todo to what `Holder`
 * has, and `Outside` takes it from there, by a type that says nothing of the data or by its own.
 */
function handOvers(): Record<string, string> {
  const files: Record<string, string> = {};
  const types = {
    Any: 'any',
    Unknown: 'unknown',
    Rec: 'Record<string, unknown>',
    Row: '{ title: string; secret: string }',
  };
  for (const [suffix, type] of Object.entries(types)) {
    const read = (value: string) =>
      type.startsWith('{') || type === 'any' ? `${value}.secret` : `(${value} as { secret: string }).secret`;
    const shape = (name: string, holder: string, outside: string, screen: string, holds: string) => {
      const base = `${name}${suffix}`;
      files[`src/${base}Holder.ts`] = holder;
      files[`src/${base}Outside.ts`] = `import { ${holds} } from './${base}Holder';\n${outside}\n`;
      files[`src/${base}Screen.tsx`] =
        `import { startQuery } from './graphql';\nimport { ${holds} } from './${base}Holder';\nexport function ${base}Screen() {\n  const todos = startQuery().todos;\n  ${screen}\n  return null;\n}\n`;
    };
    shape(
      'Registry',
      `export const handlers: ((todo: ${type}) => unknown)[] = [];\n`,
      `handlers.push((todo) => ${read('todo')});`,
      'for (const todo of todos) handlers.forEach((handle) => handle(todo));',
      'handlers',
    );
    shape(
      'Emitter',
      `const heard: ((todo: ${type}) => unknown)[] = [];\nexport const bus = { on(hear: (todo: ${type}) => unknown) { heard.push(hear); }, emit(todo: ${type}) { for (const hear of heard) hear(todo); } };\n`,
      `bus.on((todo) => ${read('todo')});`,
      'for (const todo of todos) bus.emit(todo);',
      'bus',
    );
    shape(
      'Slot',
      `export const current: { todo: ${type} | null } = { todo: null };\n`,
      `export const shown = () => ${read('current.todo!')};`,
      'current.todo = todos[0]!;',
      'current',
    );
    shape(
      'Cache',
      `export const cache = new Map<string, ${type}>();\n`,
      `export const shown = (id: string) => ${read('cache.get(id)!')};`,
      'for (const todo of todos) cache.set(todo.id, todo);',
      'cache',
    );
    shape(
      'Patched',
      `export class Format { row(todo: ${type}): unknown { return typeof todo; } }\n`,
      `Format.prototype.row = function (todo: ${type}) { return ${read('todo')}; };`,
      'for (const todo of todos) console.log(new Format().row(todo));',
      'Format',
    );
    shape(
      'Plugged',
      `export interface Row { cell(todo: ${type}): unknown }\nexport const plugged: { row: Row | null } = { row: null };\n`,
      `class Mine { cell(todo: ${type}) { return ${read('todo')}; } }\nplugged.row = new Mine();`,
      'for (const todo of todos) console.log(plugged.row!.cell(todo));',
      'plugged',
    );
    shape(
      'Unread',
      `export const rows: ((todo: ${type}) => unknown)[] = [];\n`,
      `rows.push((todo) => Object.entries(todo as object));`,
      'for (const todo of todos) rows.forEach((row) => row(todo));',
      'rows',
    );
  }
  return files;
}

describe.each<BackendName>(['typescript', 'tsrs'])('the modules a check of the project analyses, on %s', (backend) => {
  it(
    'says the same as with every module analysed, however data gets to a module that imports nothing of the schema',
    async () => {
      const root = project({
        ...handOvers(),
        // What a module that is left out says of its text alone, and one that may have meant the schema.
        'src/broken.ts': 'export const broken = (;\n',
        'src/misspelt.ts':
          "import { startQuery } from './grahpql';\nexport const misspelt = () => startQuery().viewer;\n",
        'src/plain.ts':
          "import { join } from './text';\nexport const plain = (names: { name: string }[]) => join(names.map((each) => each.name));\n",
        'src/text.ts': "export const join = (words: string[]) => words.join(' ');\n",
      });
      const compiler = await create(root, backend);
      try {
        const some = said(compiler);
        const every = await everyModule(async () => {
          const whole = await create(root, backend);
          try {
            const all = said(whole);
            expect(analysed(whole)).toEqual(
              whole
                .sourceFiles()
                .map((file) => file.slice(root.length + 5))
                .filter((file) => file !== 'graphql.ts'),
            );
            return all;
          } finally {
            whole.close();
          }
        });
        expect(some).toEqual(every);
        expect(some.documents.length).toBeGreaterThan(20);
        expect(some.diagnostics.length).toBeGreaterThan(10);
        const modules = compiler.schemaModules().map((file) => file.slice(root.length + 5));
        expect(modules.filter((file) => /Outside|plain|text|broken/.test(file))).toEqual([]);
        expect(modules).toContain('misspelt.ts');
        expect(analysed(compiler)).not.toContain('plain.ts');
      } finally {
        compiler.close();
      }
    },
    compileLimit(6),
  );

  it(
    'analyses a module from the edit that makes it reach the schema until the one that ends it, as a cold check does',
    async () => {
      const plain = {
        'src/leaf.ts': 'export const label = (name: string) => name.trim();\n',
        'src/middle.ts': "import { label } from './leaf';\nexport const middle = () => label('x');\n",
        'src/top.ts': "import { middle } from './middle';\nexport const top = () => middle();\n",
      };
      const root = project({
        ...plain,
        'src/Screen.tsx':
          "import { startQuery } from './graphql';\nexport function Screen() { return <p>{startQuery().viewer?.name}</p>; }\n",
      });
      const middle = join(root, 'src', 'middle.ts');
      const compiler = await create(root, backend);
      const names = () =>
        compiler
          .schemaModules()
          .map((file) => file.slice(root.length + 5))
          .filter((file) => file in { 'leaf.ts': 1, 'middle.ts': 1, 'top.ts': 1 });
      const cold = async () => {
        const fresh = await create(root, backend);
        try {
          return said(fresh);
        } finally {
          fresh.close();
        }
      };
      try {
        expect(names()).toEqual([]);
        const before = said(compiler);
        const queries =
          "import { startQuery } from './graphql';\nimport { label } from './leaf';\nexport const middle = () => startQuery().todos.map((todo) => label(todo.title));\n";
        writeFileSync(middle, queries);
        compiler.update({ changed: [middle] });
        expect(names()).toEqual(['leaf.ts', 'middle.ts', 'top.ts']);
        const during = said(compiler);
        expect(during).toEqual(await cold());
        expect(during.documents).toHaveLength(before.documents.length + 1);
        writeFileSync(middle, plain['src/middle.ts']);
        compiler.update({ changed: [middle] });
        expect(names()).toEqual([]);
        expect(said(compiler)).toEqual(before);
      } finally {
        compiler.close();
      }
    },
    compileLimit(4),
  );

  it(
    'analyses every module where imports do not tell: a global of a schema type, or a package that can import the project',
    async () => {
      const files = {
        'src/Screen.tsx':
          "import { startQuery } from './graphql';\nexport function Screen() { return <p>{startQuery().viewer?.name}</p>; }\n",
        'src/plain.ts': 'export const plain = 1;\n',
      };
      const left = async (more: Record<string, string>) => {
        const compiler = await create(project({ ...files, ...more }), backend);
        try {
          const modules = new Set(compiler.schemaModules());
          return compiler
            .sourceFiles()
            .filter((file) => !modules.has(file))
            .map((file) => file.slice(compiler.config.root.length + 5));
        } finally {
          compiler.close();
        }
      };
      expect(await left({})).toEqual(['plain.ts']);
      expect(
        await left({
          'src/globals.d.ts': "declare global { var shown: import('./graphql').User; }\nexport {};\n",
          'src/shows.ts': 'export const name = () => shown.name;\n',
        }),
      ).toEqual([]);
      // A global of something else tells nothing of the schema. (A declaration file is no module of `sourceFiles`.)
      expect(await left({ 'src/globals.d.ts': 'declare var shown: string;\n' })).toEqual(['plain.ts']);
      const dependency = (name: string, dependencies: Record<string, string>, types: string) => ({
        [`node_modules/${name}/package.json`]: JSON.stringify({
          name,
          version: '1.0.0',
          types: 'index.d.ts',
          dependencies,
        }),
        [`node_modules/${name}/index.d.ts`]: types,
      });
      const uses = { 'src/uses.ts': "import { card } from 'cards';\nexport const uses = () => card();\n" };
      // A package made with TactiQL can hold schema data: also through another package, which its package.json names.
      expect(
        await left({
          ...uses,
          ...dependency('cards', { inner: '1' }, "export { card } from 'inner';\n"),
          ...dependency('inner', { '@tactiql/runtime': '1' }, 'export declare function card(): { name: string };\n'),
        }),
      ).toEqual(['plain.ts']);
      expect(await left({ ...uses, ...dependency('cards', {}, 'export declare function card(): string;\n') })).toEqual([
        'plain.ts',
        'uses.ts',
      ]);
      expect(
        await left({
          ...uses,
          'package.json': '{ "name": "app" }',
          ...dependency('cards', { app: '1' }, 'export declare function card(): string;\n'),
        }),
      ).toEqual([]);
      // A path out of node_modules says it when no package.json does, however many packages are between.
      const names = (path: string) => ({
        ...uses,
        ...dependency('cards', {}, "export { card } from 'inner';\n"),
        ...dependency('inner', {}, `export { startQuery as card } from '${path}';\n`),
      });
      expect(await left(names('../../src/graphql'))).toEqual([]);
      expect(await left(names('../../src/graphql.js'))).toEqual([]);
      expect(await left(names('../../elsewhere/graphql'))).toEqual(['plain.ts', 'uses.ts']);
    },
    compileLimit(10),
  );

  it(
    'says a mapped import of the schema that does not resolve, as with every module analysed',
    async () => {
      const root = project({
        'tsconfig.json': JSON.stringify({
          compilerOptions: { ...COMPILER_OPTIONS, paths: { '~/*': ['./src/*'] } },
          include: ['src'],
        }),
        'src/misspelt.ts':
          "import { startQuery } from '~/grahpql';\nexport const misspelt = () => startQuery().viewer?.name;\n",
        'src/plain.ts': "import missing from '~/missing';\nexport const plain = missing;\n",
      });
      const compiler = await create(root, backend);
      try {
        const some = said(compiler);
        expect(some.diagnostics.map(({ code }) => code)).toEqual(['TACTIQL1353']);
        expect(some).toEqual(
          await everyModule(async () => {
            const whole = await create(root, backend);
            try {
              return said(whole);
            } finally {
              whole.close();
            }
          }),
        );
        expect(analysed(compiler)).not.toContain('plain.ts');
      } finally {
        compiler.close();
      }
    },
    compileLimit(2),
  );
});
