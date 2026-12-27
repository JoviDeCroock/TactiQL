/**
 * A check of the project analyses only the modules a type of the schema can be in (`Compiler.schemaModules`). Leaving a module
 * out must never change what the check says: each project here is checked twice, once with every module analysed.
 */
import { copyFileSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { CallerIndex } from '../src/project/callers.ts';
import { BuildSession, Compiler, resolveConfig, snapshotOf, type BackendName } from '../src/index.ts';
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
/**
 * After a check, a build that ends with its output (`TransformOptions.once`) compiles the modules left out from their
 * text: every module's code is as it is with each analysed, and the build says the same, of whichever module it is.
 */
function buildsTheSame(compiler: Compiler): void {
  const build = (once: boolean) => {
    const results = compiler.sourceFiles().map((file) => compiler.transform(file, undefined, { once }));
    return {
      code: results.map((result) => result && { code: result.code, map: result.map, operations: result.operations }),
      says: [
        ...new Set(results.flatMap((result) => result?.diagnostics ?? []).map((each) => JSON.stringify(each))),
      ].sort(),
    };
  };
  const before = analysed(compiler);
  const once = build(true);
  expect(analysed(compiler)).toEqual(before);
  expect(once).toEqual(build(false));
  expect(analysed(compiler).length).toBeGreaterThan(before.length);
}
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

/** Types a module can give data it is handed, from one that says nothing of it to one that says all that is read. */
const LOOSE: Record<string, string> = {
  Any: 'any',
  Unknown: 'unknown',
  Rec: 'Record<string, unknown>',
  Obj: 'object',
  Row: '{ title: string; secret: string }',
  Part: '{ title: string }',
  Opt: '{ title: string; secret?: string }',
  Idx: '{ [key: string]: any }',
};
const secretOf = (type: string, v: string) =>
  type === 'any' || /^\{ title: string; secret: s/.test(type) || /key: string/.test(type)
    ? `${v}.secret`
    : `(${v} as { secret: string }).secret`;
/**
 * Ways a module that imports nothing of the schema gets data from one that imports it, and reads it itself: "inner" is its
 * code, by the type it gives the data.
 */
const HANDED_IN: Record<string, (t: string) => { inner: string; use: string; screen: string }> = {
  param: (t) => ({
    inner: `export function show(todo: ${t}) { return ${secretOf(t, 'todo')}; }`,
    use: 'show',
    screen: 'for (const todo of todos) show(todo);',
  }),
  nested: (t) => ({
    inner: `const deep = (todo: ${t}) => ${secretOf(t, 'todo')};\nexport function show(todo: ${t}) { return [1].map(() => deep(todo)); }`,
    use: 'show',
    screen: 'todos.map(show);',
  }),
  slot: (t) => ({
    inner: `export const current: { todo: ${t} | null } = { todo: null };\nexport const shown = () => ${secretOf(t, 'current.todo!')};`,
    use: 'current',
    screen: 'current.todo = todos[0]!;',
  }),
  letSlot: (t) => ({
    inner: `let kept: ${t};\nexport const keep = (todo: ${t}) => { kept = todo; };\nexport const shown = () => ${secretOf(t, 'kept')};`,
    use: 'keep',
    screen: 'keep(todos[0]!);',
  }),
  cache: (t) => ({
    inner: `export const cache = new Map<string, ${t}>();\nexport const shown = (id: string) => ${secretOf(t, 'cache.get(id)!')};`,
    use: 'cache',
    screen: 'for (const todo of todos) cache.set(todo.id, todo);',
  }),
  list: (t) => ({
    inner: `export const rows: ${t}[] = [];\nexport const shown = () => rows.map((row) => ${secretOf(t, 'row')});`,
    use: 'rows',
    screen: 'rows.push(...todos);',
  }),
  bus: (t) => ({
    inner: `const heard: ((todo: ${t}) => unknown)[] = [(todo) => ${secretOf(t, 'todo')}];\nexport const emit = (todo: ${t}) => { for (const hear of heard) hear(todo); };`,
    use: 'emit',
    screen: 'for (const todo of todos) emit(todo);',
  }),
  cls: (t) => ({
    inner: `export class Box { constructor(private todo: ${t}) {} show() { return ${secretOf(t, 'this.todo')}; } }`,
    use: 'Box',
    screen: 'for (const todo of todos) new Box(todo).show();',
  }),
  setter: (t) => ({
    inner: `class Store { #todo: ${t}; set todo(t: ${t}) { this.#todo = t; } show() { return ${secretOf(t, 'this.#todo')}; } }\nexport const store = new Store();`,
    use: 'store',
    screen: 'store.todo = todos[0]!;',
  }),
  callback: (t) => ({
    inner: `export function run(get: () => ${t}) { const todo = get(); return ${secretOf(t, 'todo')}; }`,
    use: 'run',
    screen: 'run(() => todos[0]!);',
  }),
  promise: (t) => ({
    inner: `export async function run(todo: Promise<${t}>) { return ${secretOf(t, '(await todo)')}; }`,
    use: 'run',
    screen: 'void run(Promise.resolve(todos[0]!));',
  }),
  generic: (t) => ({
    inner: `export function first<T>(rows: readonly T[], by: (row: T) => unknown) { const row = rows[0]!; by(row); return ${t === 'any' ? '(row as any).secret' : '(row as unknown as { secret: string }).secret'}; }`,
    use: 'first',
    screen: 'first(todos, (todo) => todo.title);',
  }),
  bounded: (t) => ({
    inner: `export function first<T extends { title: string }>(row: T) { return ${t === 'any' ? '(row as any).secret' : 'Object.entries(row)'}; }`,
    use: 'first',
    screen: 'first(todos[0]!);',
  }),
  whole: (t) => ({
    inner: `export function dump(todo: ${t}) { return JSON.stringify(todo); }`,
    use: 'dump',
    screen: 'dump(todos[0]!);',
  }),
  returns: (t) => ({
    inner: `const same = (todo: ${t}) => todo;\nexport function show(todo: ${t}) { return ${secretOf(t, 'same(todo)')}; }`,
    use: 'show',
    screen: 'show(todos[0]!);',
  }),
  write: (t) => ({
    inner: `export const box: { rows: ${t}[] } = { rows: [] };\nexport function add(todo: ${t}) { box.rows = [...box.rows, todo]; }\nexport const shown = () => box.rows.map((row) => ${secretOf(t, 'row')});`,
    use: 'add',
    screen: 'todos.forEach(add);',
  }),
  member: (t) => ({
    inner: `export const api = { show: null as null | ((todo: ${t}) => unknown) };\napi.show = (todo) => ${secretOf(t, 'todo')};`,
    use: 'api',
    screen: 'api.show!(todos[0]!);',
  }),
  component: (t) => ({
    inner: `export function Row(props: { todo: ${t} }) { return ${secretOf(t, 'props.todo')} as never; }`,
    use: 'Row',
    screen: 'if (todos.length) return <Row todo={todos[0]!} />;',
  }),
  spreadProps: (t) => ({
    inner: `export function Row(props: { title: string; more?: ${t} }) { return Object.keys(props) as never; }`,
    use: 'Row',
    screen: 'if (todos.length) return <Row {...todos[0]!} />;',
  }),
  relay: (t) => ({
    inner: `import { sink } from './relaySINK';\nexport const pass = (todo: ${t}) => sink(todo);`,
    use: 'pass',
    screen: 'pass(todos[0]!);',
  }),
  thrown: () => ({
    inner: `export function attempt(run: () => void) { try { run(); } catch (error) { return (error as { secret: string }).secret; } }`,
    use: 'attempt',
    screen: 'attempt(() => { throw todos[0]!; });',
  }),
  dyn: (t) => ({
    inner: `export function get(todo: ${t}, key: string) { return (todo as Record<string, unknown>)[key]; }`,
    use: 'get',
    screen: "get(todos[0]!, 'secret');",
  }),
  destruct: (t) => ({
    inner: `export function show({ todo: { secret } }: { todo: ${/secret|any/.test(t) ? t : 'any'} }) { return secret; }`,
    use: 'show',
    screen: 'show({ todo: todos[0]! });',
  }),
};

/** `HANDED_IN` in every type of `LOOSE`: a module that is handed the data, and the screen that hands it. */
function handedIn(names: readonly string[]): Record<string, string> {
  const files: Record<string, string> = {};
  for (const name of names) {
    const make = HANDED_IN[name]!;
    for (const [suffix, type] of Object.entries(LOOSE)) {
      const base = `${name}${suffix}`;
      const { inner, use, screen } = make(type);
      files[`src/${base}Inner.ts`] = `${inner.replace('relaySINK', `${base}Sink`)}\n`;
      if (name === 'relay')
        files[`src/${base}Sink.ts`] = `export const sink = (todo: ${type}) => ${secretOf(type, 'todo')};\n`;
      files[`src/${base}Screen.tsx`] =
        `import { startQuery } from './graphql';\nimport { ${use} } from './${base}Inner';\nexport function ${name[0]!.toUpperCase()}${base.slice(1)}() {\n  const todos = startQuery().todos;\n  ${screen}\n  return null;\n}\n`;
    }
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
        buildsTheSame(compiler);
      } finally {
        compiler.close();
      }
    },
    compileLimit(6),
  );

  it(
    'says the same as with every module analysed of data handed to a module that reads it by a type of its own',
    async () => {
      const told = async (root: string, builds = false) => {
        const compiler = await create(root, backend);
        try {
          const { diagnostics, ...rest } = said(compiler);
          // (A module's own come in the order its analysis finds them, which what was asked before can change.)
          const result = {
            ...rest,
            diagnostics: diagnostics.map((each) => JSON.stringify(each)).sort(),
            analysed: analysed(compiler),
          };
          if (builds) buildsTheSame(compiler);
          return result;
        } finally {
          compiler.close();
        }
      };
      const compare = async (names: readonly string[]) => {
        const root = project(handedIn(names));
        const { analysed: some, ...narrow } = await told(root, !names.includes('callback'));
        const { analysed: all, ...whole } = await everyModule(() => told(root));
        expect(narrow).toEqual(whole);
        const inner = (files: readonly string[]) => files.filter((name) => name.endsWith('Inner.ts'));
        expect(inner(all)).toHaveLength(names.length * Object.keys(LOOSE).length);
        return {
          said: narrow.diagnostics.length,
          analysed: [...new Set(inner(some).map((name) => name.replace(/[A-Z].*/, '')))],
        };
      };
      // One hands on a function that returns the data, with which none is left out: in a project of its own.
      const values = await compare(Object.keys(HANDED_IN).filter((name) => name !== 'callback'));
      const callback = await compare(['callback']);
      expect(values.said + callback.said).toBeGreaterThan(80);
      // Data lands in a module by a type parameter: that one is analysed whole.
      expect(values.analysed).toEqual(['generic']);
      expect(callback.analysed).toEqual(['callback']);
    },
    compileLimit(6),
  );

  it(
    'refuses an object with the data in it that a module hands on in turn, in the module too',
    async () => {
      const files: Record<string, string> = {};
      const picked = `import type { ComponentType } from 'react';\nconst pick: Record<string, ComponentType<any>> = {};\nconst One = pick['a']!;\n`;
      const context = `import { createContext } from 'react';\nconst Ctx = createContext<any>(null);\nconst { Provider } = Ctx;\n`;
      const hands = {
        prop: `${picked}const give = (todo: Handed) => <One value={{ todo }} />;`,
        spread: `${picked}const give = (todo: Handed) => <One {...{ todo }} />;`,
        child: `${picked}const give = (todo: Handed) => <One>{{ todo } as any}</One>;`,
        provider: `${context}const give = (todo: Handed) => <Provider value={{ todo }} />;`,
        member: `${context}const give = (todo: Handed) => <Ctx.Provider value={{ todo }} />;`,
        thrown: 'const give = (todo: Handed) => { throw { todo }; };',
      };
      for (const [name, code] of Object.entries(hands)) {
        for (const [suffix, type] of Object.entries(LOOSE)) {
          const base = `${name}${suffix}`;
          files[`src/${base}Inner.tsx`] =
            `${code}\ntype Handed = ${type};\nexport function Give({ todo }: { todo: Handed }) { return <>{give(todo)}</>; }\n`;
          files[`src/${base}Screen.tsx`] =
            `import { startQuery } from './graphql';\nimport { Give } from './${base}Inner';\nexport function ${base}Screen() { return <>{startQuery().todos.map((todo) => <Give todo={todo} />)}</>; }\n`;
        }
      }
      const root = project(files);
      const told = async (narrow = false) => {
        const compiler = await create(root, backend);
        try {
          const { diagnostics, ...rest } = said(compiler);
          if (narrow) buildsTheSame(compiler);
          return { ...rest, diagnostics: diagnostics.map((each) => JSON.stringify(each)).sort() };
        } finally {
          compiler.close();
        }
      };
      const narrow = await told(true);
      expect(narrow).toEqual(await everyModule(() => told()));
      for (const name of Object.keys(hands)) {
        expect(
          narrow.diagnostics.filter((each) => each.includes(`${name}AnyInner.tsx`)),
          name,
        ).not.toHaveLength(0);
      }
    },
    compileLimit(6),
  );

  it(
    'asks nothing of what a module without a type of the schema does with its own values, however much of it there is',
    async () => {
      const requests = async (helpers: number) => {
        const files: Record<string, string> = {
          'src/Screen.tsx': `import { startQuery } from './graphql';\n${Array.from({ length: helpers }, (_, i) => `import { label${i} } from './label${i}';\n`).join('')}export function Screen() { return <p>{startQuery().viewer?.name}{${helpers ? Array.from({ length: helpers }, (_, i) => `label${i}([])`).join(' + ') : "''"}}</p>; }\n`,
        };
        for (let i = 0; i < helpers; i++) {
          files[`src/label${i}.ts`] =
            `interface Row { name: string; rows: Row[] }\nconst names = new Map<string, Row>();\nconst own = (row: Row): string => { names.set(row.name, row); return row.rows.map(own).join(row.name); };\n` +
            Array.from(
              { length: 20 },
              (_, n) =>
                `const by${n} = (rows: Row[]) => rows.map((row) => own({ ...row, rows })).concat(rows.flatMap((row) => row.rows.map(own)));\n`,
            ).join('') +
            `export const label${i} = (rows: Row[]) => [${Array.from({ length: 20 }, (_, n) => `by${n}(rows)`).join(', ')}].flat().length;\n`;
        }
        const compiler = await create(project(files), backend);
        try {
          const { transport } = (
            compiler as unknown as { api: { client: { transport: Record<string, (...args: unknown[]) => unknown> } } }
          ).api.client;
          let count = 0;
          for (const method of ['requestSync', 'requestBinarySync']) {
            const send = transport[method]?.bind(transport);
            if (send) transport[method] = (...args) => (count++, send(...args));
          }
          said(compiler);
          return count;
        } finally {
          compiler.close();
        }
      };
      const [one, four] = [await requests(1), await requests(4)];
      expect(four - one, `${one} requests with 1 helper module, ${four} with 4`).toBeLessThanOrEqual(3 * 25);
    },
    compileLimit(4),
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
        // (What it calls gets data, and no type of the schema.)
        expect(names()).toEqual(['middle.ts', 'top.ts']);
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
      // One declared in a module that reaches the schema, of nothing the module names; then of a type it imports, and of its own.
      const boot = (declared: string) => ({
        'src/boot.ts': `import { startQuery } from './graphql';\nimport type { User } from './graphql';\ninterface Own { user: User }\ndeclare global { interface Window { ${declared} } }\nexport const boot = (): Own => ({ user: startQuery().viewer! });\n`,
      });
      expect(await left(boot('events: unknown[]'))).toEqual(['plain.ts']);
      expect(await left(boot('shown: User'))).toEqual([]);
      expect(await left(boot('shown: Own'))).toEqual([]);
      expect(await left(boot("shown: import('./graphql').User"))).toEqual([]);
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

  it(
    'says what a module of its own does with data a function it was given returns, though nothing it imports is of the schema',
    async () => {
      const read = (value: string) => `(${value} as { secret: string }).secret`;
      // [the module without the schema, what the screen does with it, its imports of it, another such module]
      const ways: Record<string, [string, string, string, string?]> = {
        Slot: [
          `let held: (() => unknown) | undefined;\nexport const hold = (get: () => unknown) => { held = get; };\nexport const show = () => ${read('held!()')};`,
          'hold(() => todos[0]!); show();',
          'hold, show',
        ],
        Member: [
          `export const slot: { get?: () => object } = {};\nexport const show = () => ${read('slot.get!()')};`,
          'slot.get = () => todos[0]!; show();',
          'slot, show',
        ],
        List: [
          `export function each(gets: (() => { title: string })[]) { for (const get of gets) void ${read('(get() as unknown)')}; }`,
          'each([() => todos[0]!]);',
          'each',
        ],
        Options: [
          `export class Reader { private readonly get: () => Record<string, unknown>; constructor(options: { get: () => Record<string, unknown> }) { this.get = options.get; } show() { return ${read('this.get()')}; } }`,
          'new Reader({ get: () => ({ ...todos[0]! }) }).show(); new Reader({ get: () => todos[0]! as never }).show();',
          'Reader',
        ],
        Context: [
          `import { createContext, useContext } from 'react';\nexport const Held = createContext<() => unknown>(() => null);\nexport function Shown() { const get = useContext(Held); return <p>{${read('get()')}}</p>; }`,
          'void (<Held.Provider value={() => todos[0]!}><Shown /></Held.Provider>);',
          'Held, Shown',
        ],
        Override: [
          `export abstract class Reader { abstract get(): unknown; show() { return ${read('this.get()')}; } }`,
          'class Mine extends Reader { get() { return todos[0]!; } }\n  new Mine().show();',
          'Reader',
        ],
        // The one that reads the data is not the one that holds the function.
        Chain: [
          `import { got } from './ChainInner';\nexport { hold } from './ChainInner';\nexport const show = () => ${read('got()')};`,
          'hold(() => todos[0]!); show();',
          'hold, show',
          'let held: (() => unknown) | undefined;\nexport const hold = (get: () => unknown) => { held = get; };\nexport const got = () => held!();',
        ],
      };
      const files: Record<string, string> = {};
      for (const [name, [outside, screen, imports, inner]] of Object.entries(ways)) {
        files[`src/${name}.tsx`] = `${outside}\n`;
        if (inner) files[`src/${name}Inner.ts`] = `${inner}\n`;
        files[`src/${name}Screen.tsx`] =
          `import { startQuery } from './graphql';\nimport { ${imports} } from './${name}';\nexport function ${name}Screen() {\n  const todos = startQuery().todos;\n  ${screen}\n  return <p>{todos[0]?.title}</p>;\n}\n`;
      }
      // Modules nothing of the schema imports, directly or through others: only an entry of their own does.
      Object.assign(files, {
        'src/bag.ts': 'export const bag: { get?: () => unknown; todo?: unknown } = {};\n',
        'src/BagScreen.tsx':
          "import { startQuery } from './graphql';\nimport { bag } from './bag';\nexport function BagScreen() { const todos = startQuery().todos; bag.get = () => todos[0]!; bag.todo = todos[0]; return <p>{todos[0]?.title}</p>; }\n",
        'src/taker.ts':
          "import { bag } from './bag';\nexport const taken = () => (bag.get!() as { secret: string }).secret;\n",
        'src/thrower.ts': "import { bag } from './bag';\nexport const thrown = () => { throw { todo: bag.todo }; };\n",
        'src/entry.ts': "import { taken } from './taker';\nimport { thrown } from './thrower';\ntaken();\nthrown();\n",
      });
      const root = project(files);
      const compiler = await create(root, backend);
      try {
        const region = compiler.schemaModules();
        const some = said(compiler);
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
        const says = new Set(some.diagnostics.map(({ file }) => file.slice(root.length + 5)));
        for (const name of Object.keys(ways)) {
          const module = name === 'Chain' ? 'ChainInner.ts' : `${name}.tsx`;
          expect(region).not.toContain(join(root, 'src', module));
          expect(says, name).toContain(module);
        }
        expect(says).toContain('taker.ts');
        expect(says).toContain('thrower.ts');
      } finally {
        compiler.close();
      }
    },
    compileLimit(3),
  );

  it(
    'leaves out no module once one hands on a function that returns data, however it does',
    async () => {
      // [what the screen does with a module without the schema, what it declares outside its component]
      const ways: Record<string, [string, string?]> = {
        Argument: ['use.hold(GET);'],
        Named: ['const get = GET; use.hold(get);'],
        Alias: ['const get = GET; const again = get as () => object; use.hold(again);'],
        Let: ['let get: () => unknown = () => 1; get = GET; use.hold(get);'],
        Declared: ['function get() { return todos[0]!; }\n  use.hold(get);'],
        Destructured: ['const [get] = [GET]; use.hold(get!);'],
        Either: ['use.hold(todos.length > 1 ? () => 1 : GET);'],
        Bound: ['const get = GET; use.hold(get.bind(null));'],
        Wrapped: ['use.hold(useCallback(GET, []));'],
        Untyped: ['use.any(GET);'],
        Generic: ['use.hold(use.same(GET));'],
        Maker: ['use.hold(() => GET);'],
        Each: ['todos.forEach((todo) => use.hold(() => todo));'],
        Later: ['void Promise.resolve().then(() => use.hold(GET));'],
        Member: ['use.slot.get = GET;'],
        Property: ['use.object({ get: GET });'],
        Method: ['use.object({ get() { return todos[0]!; } });'],
        Spread: ['const all = { get: GET }; use.object({ ...all });'],
        List: ['use.list.push(GET);'],
        Prop: ['void (<use.Shows get={GET} />);'],
        Child: ['void (<use.Child>{GET}</use.Child>);'],
        Subclass: ['use.object(new (class extends use.Base { override get() { return todos[0]!; } })());'],
        Instance: [
          'use.object(new Rows(todos));',
          'class Rows { constructor(readonly todos: readonly Todo[]) {} get = () => this.todos[0]!; }',
        ],
        Returned: [
          'const { save } = useSave(todos); use.hold(save);',
          'const useSave = (todos: readonly Todo[]) => ({ save: GET });',
        ],
        ReturnedWhole: [
          'const saved = useKept(todos); void saved.save(); use.object({ get: saved.save });',
          'const useKept = (todos: readonly Todo[]) => { const save = GET; return { save }; };',
        ],
        ReturnedList: [
          'const [save] = useKept(todos); void (<use.Shows get={save} />);',
          'function useKept(todos: readonly Todo[]) { const save = GET; return [save] as const; }',
        ],
        ReturnedAgain: [
          'const { save } = useAgain(todos); use.hold(save);',
          'const useKept = (todos: readonly Todo[]) => ({ save: GET });\nconst useAgain = (todos: readonly Todo[]) => useKept(todos);',
        ],
        ReturnedHook: [
          'void useKept(todos).save(); use.object({ get: useKept });',
          'const useKept = (todos: readonly Todo[]) => ({ save: GET });',
        ],
        ReturnedEach: [
          'const saves = useSaves(todos); saves.forEach((save) => use.hold(save));',
          'const useSaves = (todos: readonly Todo[]) => { const save = GET; return [save]; };',
        ],
        ReturnedAt: [
          'use.hold(useSaves(todos).at(0)!);',
          'const useSaves = (todos: readonly Todo[]) => { const save = GET; return [save]; };',
        ],
        ReturnedValues: [
          'const saves = useSaves(todos); for (const save of saves.values()) use.hold(save);',
          "const useSaves = (todos: readonly Todo[]) => { const save = GET; return new Map([['save', save]]); };",
        ],
        Component: ['void (<use.Shows get={() => todos[0]!} />);'],
        Hook: ['use.hold(useFirst);', 'const useFirst = () => startQuery().todos[0]!;'],
        Namespace: ['use.object(getters);', "import * as getters from './getters';"],
        Renamed: ['const all = getters; use.object(all);', "import * as getters from './getters';"],
        Loaded: ["void import('./getters').then((all) => use.object(all));"],
      };
      const quiet = {
        Called: 'const get = GET; void get().title;',
        Plain: 'use.hold(() => todos.length);',
        Run: 'void todos.map((todo) => todo);',
        Lazy: "void lazy(() => import('./Getters'));",
        // What a hook returns, as long as it is only called.
        Taken: 'const { save } = useSaved(todos); void save().title;',
        MemberCalled: 'const saved = useSaved(todos); void saved.save().title;',
        Direct: 'void useSaved(todos).save().title;',
        Compared: 'const { save } = useSaved(todos); useEffect(() => { void save(); }, [save]);',
        Handler: 'const { save } = useSaved(todos); void (<button onClick={() => save()} />);',
      };
      const files: Record<string, string> = {
        'src/use.tsx':
          'let held: unknown;\nexport const hold = (get: () => unknown) => { held = get; };\nexport const any = (get: any) => { held = get; };\nexport const object = (given: { get(): unknown }) => { held = given; };\nexport const same = <T,>(value: T): T => value;\n' +
          'export const slot: { get?: () => unknown } = {};\nexport const list: (() => unknown)[] = [];\nexport class Base { get(): unknown { return held; } }\n' +
          'export const Shows = (props: { get: () => unknown }) => <p>{String(typeof props.get)}</p>;\nexport const Child = (props: { children: () => unknown }) => <p>{String(typeof props.children)}</p>;\n',
        'src/getters.ts':
          "import { startQuery } from './graphql';\nexport function get() { return startQuery().todos[0]!; }\n",
        'src/Getters.tsx':
          "import { get } from './getters';\nexport const useFirst = () => get();\nexport default function Getters() { return <p>{useFirst().title}</p>; }\n",
      };
      const screen = (name: string, does: string, declares = '') => {
        files[`src/${name}.tsx`] =
          `import { lazy, useCallback, useEffect } from 'react';\nimport { startQuery, type Todo } from './graphql';\nimport * as use from './use';\nexport const uses = [lazy, useCallback, useEffect, use];\nexport type Each = Todo;\n${declares.replace('GET', '() => todos[0]!')}\n` +
          `export function ${name}() {\n  const todos = startQuery().todos;\n  ${does.replace('GET', '() => todos[0]!')}\n  return <p>{todos[0]?.title}</p>;\n}\n`;
      };
      for (const [name, [does, declares]] of Object.entries(ways)) screen(name, does, declares);
      for (const [name, does] of Object.entries(quiet)) {
        const saved = 'const useSaved = (todos: readonly Todo[]) => { const save = GET; return { save }; };';
        screen(name, does, does.includes('useSaved') ? saved : '');
      }
      const root = project(files);
      const compiler = await create(root, backend);
      try {
        const hands = (name: string) => {
          const module = compiler.analyze(join(root, 'src', `${name}.tsx`))!;
          return module.handsOnGetter(true);
        };
        expect(Object.keys(ways).filter((name) => !hands(name))).toEqual([]);
        expect(Object.keys(quiet).filter(hands)).toEqual([]);
        said(compiler);
        expect(analysed(compiler)).toContain('use.tsx');
      } finally {
        compiler.close();
      }
    },
    compileLimit(2),
  );

  it(
    'leaves the others out where none is handed on, and an object open for an any alone is none',
    async () => {
      const root = project({
        'src/quiet.ts':
          'let held: (() => unknown) | undefined;\nexport const hold = (get: () => unknown) => { held = get; };\nexport const read = () => (held!() as { secret: string }).secret;\n',
        'src/untyped.ts': 'export const untyped = (): any => JSON.parse("{}");\n',
        // (The other one is looked into for what it does with what it is called with.)
        'src/aside.ts':
          'let held: (() => unknown) | undefined;\nexport const hold = (get: () => unknown) => { held = get; };\nexport const read = () => (held!() as { secret: string }).secret;\n',
        'src/Screen.tsx':
          "import { startQuery } from './graphql';\nimport { hold, read } from './quiet';\nimport { untyped } from './untyped';\nexport function Screen() {\n  const todos = startQuery().todos;\n  hold(() => ({ ...untyped(), open: true }));\n  return <p onClick={() => read()}>{todos.map((todo) => todo.title)}</p>;\n}\n",
      });
      const compiler = await create(root, backend);
      try {
        const some = said(compiler);
        expect(analysed(compiler)).not.toContain('aside.ts');
        buildsTheSame(compiler);
        const every = await everyModule(async () => {
          const whole = await create(root, backend);
          try {
            return said(whole);
          } finally {
            whole.close();
          }
        });
        expect(some).toEqual(every);
      } finally {
        compiler.close();
      }
    },
    compileLimit(2),
  );

  it(
    'compiles a module its check left out from its text in a build that ends with its output, and in no other',
    async () => {
      const plain = "export const plain = (names: string[]) => names.map((name) => name.trim()).join(', ');\n";
      const text = {
        'src/Row.tsx':
          "import type { Todo } from './graphql';\nexport function Row({ todo }: { todo: Todo }) { return <p>{todo.title}</p>; }\n",
        'src/Screen.tsx':
          "import { startQuery } from './graphql';\nimport { plain } from './plain';\nimport { Row } from './Row';\nexport function Screen() { return <>{plain(['a'])}{startQuery().todos.map((todo) => <Row todo={todo} />)}</>; }\n",
        'src/plain.ts': plain,
      };
      const build = async (mode: { once?: boolean }, given = plain) => {
        const root = project(text);
        const session = new BuildSession({
          config: { schema: 'schema.graphql', backend },
          snapshot: false,
        });
        await session.start(root, { serve: false, production: true, ...mode });
        try {
          const code = Object.entries({ ...text, 'src/plain.ts': given }).map(([name, source]) => {
            const result = session.transform(join(root, name), source);
            expect(result?.diagnostics ?? [], name).toEqual([]);
            return result?.code;
          });
          return { code, plain: analysed(session.compiler!).includes('plain.ts') };
        } finally {
          session.close();
        }
      };
      const once = await build({ once: true });
      const whole = await build({});
      expect(once.plain).toBe(false);
      expect(whole.plain).toBe(true);
      expect(once.code).toEqual(whole.code);
      expect(once.code.map((code) => code !== undefined)).toEqual([false, true, false]);
      // Another plugin may hand it over with a query in it: that text is another than the check read.
      const queried = await build(
        { once: true },
        `import { startQuery } from './graphql';\n${plain}export const count = () => startQuery().todos.length;\n`,
      );
      expect(queried.plain).toBe(true);
      expect(queried.code[2]).toContain('todos');
    },
    compileLimit(3),
  );
});
