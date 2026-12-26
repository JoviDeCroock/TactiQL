/**
 * Data put where another module reads it, by holder and by the type the holder gives it: every combination either
 * selects what that module reads (`secret`) or says why it cannot. R starts the query and puts each todo in the holder N
 * declares; M, which imports no schema, reads `secret` of what N holds. R itself reads nothing of a todo but what the
 * holder needs (its id as a key). A third column: the harmless ones (a Set asked with `has`, analytics sent `{ id }`).
 */
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig, type BackendName, type CheckResult } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

const schema =
  'type Query { todos: [Todo!]! } type Todo { id: ID! title: String! secret: String! author: User! } type User { id: ID! name: String! }';
const row = '{ title: string; secret?: string }';
const TYPES = [
  ['any', 'any'],
  ['unknown', 'unknown'],
  ['row', row],
  ['rec', 'Record<string, unknown>'],
  ['obj', 'object'],
  ['gen', 'G'],
] as const;

/** Each shape's files by the suffix of their name (`N.ts`, `M.ts`, `R.tsx`); `$` is the shape's own prefix. */
const shapes: Record<string, Record<string, string>> = {};
const R = (body: string, imports: string) =>
  `import { startQuery } from './graphql';\n${imports}\nexport function List() { const todos = startQuery().todos; ${body} }\n`;
for (const [t, T] of TYPES) {
  const generic = t === 'gen';
  const cast = (x: string) => (t === 'unknown' || t === 'obj' ? `(${x} as { secret: string })` : x);
  const n = (x: string) => x.replaceAll('T_', generic ? 'any' : T);
  shapes[`registry-${t}`] = {
    'N.ts': n('export const handlers: ((x: T_) => unknown)[] = [];'),
    'M.ts': `import { handlers } from './$N'; handlers.push((t) => ${cast('t')}.secret);`,
    'R.tsx': R(
      'todos.forEach((todo) => handlers.forEach((h) => h(todo))); return null;',
      `import { handlers } from './$N';`,
    ),
  };
  shapes[`on-${t}`] = {
    'N.ts': generic
      ? 'const fs: ((x: any) => unknown)[] = []; export function on<T>(f: (x: T) => unknown) { fs.push(f); } export function emit<T>(x: T) { for (const f of fs) f(x); }'
      : n(
          'const fs: ((x: T_) => unknown)[] = []; export function on(f: (x: T_) => unknown) { fs.push(f); } export function emit(x: T_) { for (const f of fs) f(x); }',
        ),
    'M.ts': `import { on } from './$N'; on((t: any) => t.secret);`,
    'R.tsx': R('todos.forEach((todo) => emit(todo)); return null;', `import { emit } from './$N';`),
  };
  const context = {
    'N.ts': n(`import { createContext } from 'react'; export const Ctx = createContext<T_ | null>(null);`),
    'M.tsx': `import { useContext } from 'react'; import { Ctx } from './$N'; export function Child() { const t = useContext(Ctx)!; return <i>{${cast('t')}.secret as string}</i>; }`,
  };
  shapes[`context-${t}`] = {
    ...context,
    'R.tsx': R(
      'return <>{todos.map((todo) => <Ctx.Provider value={todo as never}>x</Ctx.Provider>)}</>;',
      `import { Ctx } from './$N';`,
    ),
  };
  shapes[`context2-${t}`] = {
    ...context,
    'R.tsx': R(
      'return <>{todos.map((todo) => <Ctx.Provider value={todo}>x</Ctx.Provider>)}</>;',
      `import { Ctx } from './$N';`,
    ),
  };
  shapes[`object-${t}`] = {
    'N.ts': n('export const current: { todo: T_ | null } = { todo: null };'),
    'M.ts': `import { current } from './$N'; export const show = () => ${cast('current.todo!')}.secret;`,
    'R.tsx': R('current.todo = todos[0]!; return null;', `import { current } from './$N';`),
  };
  shapes[`setter-${t}`] = {
    'N.ts': n(
      'let todo: T_ | null = null; export const set = (x: T_) => { todo = x; }; export const get = () => todo;',
    ),
    'M.ts': `import { get } from './$N'; export const show = () => ${cast('get()!')}.secret;`,
    'R.tsx': R('set(todos[0]!); return null;', `import { set } from './$N';`),
  };
  shapes[`map-${t}`] = {
    'N.ts': n('export const cache = new Map<string, T_>();'),
    'M.ts': `import { cache } from './$N'; export const show = (id: string) => ${cast('cache.get(id)!')}.secret;`,
    'R.tsx': R('for (const t of todos) cache.set(t.id, t); return null;', `import { cache } from './$N';`),
  };
  // A method or a member another module gives another body.
  shapes[`proto-${t}`] = {
    'N.ts': n('export class Fmt { format(x: T_): unknown { return 1; } }'),
    'M.ts': n(`import { Fmt } from './$N'; Fmt.prototype.format = function (t: T_) { return ${cast('t')}.secret; };`),
    'R.tsx': R('return <i>{todos.map((t) => new Fmt().format(t) as string)}</i>;', `import { Fmt } from './$N';`),
  };
  shapes[`iface-${t}`] = {
    'N.ts': n(
      'export interface Formatter { format(x: T_): unknown } export const box: { current: Formatter | null } = { current: null };',
    ),
    'M.ts': n(
      `import { box, type Formatter } from './$N'; class Mine implements Formatter { format(t: T_) { return ${cast('t')}.secret; } } box.current = new Mine();`,
    ),
    'R.tsx': R('return <i>{todos.map((t) => box.current!.format(t) as string)}</i>;', `import { box } from './$N';`),
  };
  shapes[`global-${t}`] = {
    'N.d.ts': n(`declare var current_${t}: T_;`),
    'M.ts': `export const show = () => ${cast(`current_${t}`)}.secret;`,
    'R.tsx': R(`globalThis.current_${t} = todos[0]!; return null;`, ''),
  };
  shapes[`member-${t}`] = {
    'N.ts': n('export const fmt = { format: (x: T_): unknown => 1 };'),
    'M.ts': n(`import { fmt } from './$N'; fmt.format = (t: T_) => ${cast('t')}.secret;`),
    'R.tsx': R('return <i>{todos.map((t) => fmt.format(t) as string)}</i>;', `import { fmt } from './$N';`),
  };
}
// A container of the module that starts the query: read or handed out there.
const Q = "import { startQuery } from './graphql';\n";
const same: Record<string, string> = {
  map: 'const cache = new Map<string, any>();\nexport function List() { for (const t of startQuery().todos) cache.set(t.id, t); return null; }\nexport const read = (id: string) => cache.get(id).secret;',
  mapUnknown:
    'const cache = new Map<string, unknown>();\nexport function List() { for (const t of startQuery().todos) cache.set(t.id, t); return null; }\nexport const read = (id: string) => (cache.get(id) as { secret: string }).secret;',
  mapHanded:
    'const cache = new Map<string, any>();\nexport const all = () => cache;\nexport function List() { for (const t of startQuery().todos) cache.set(t.id, t); return null; }',
  mapObject:
    'const store = { cache: new Map<string, any>() };\nexport const api = store;\nexport function List() { for (const t of startQuery().todos) store.cache.set(t.id, t); return null; }',
  listAny:
    'const kept: any[] = [];\nexport function List() { kept.push(...startQuery().todos); return null; }\nexport const read = () => kept[0].secret;',
  exportLater:
    'const kept: any[] = [];\nexport { kept };\nexport function List() { kept.push(...startQuery().todos); return null; }',
  // Harmless: quiet.
  analytics:
    "declare const track: (name: string, data: unknown) => void;\nexport function List() { startQuery().todos.forEach((t) => track('seen', { id: t.id })); return null; }",
  setSame:
    'const seen = new Set<unknown>();\nexport function List() { const n = startQuery().todos.filter((t) => !seen.has(t) && seen.add(t)); return <i>{n.map((t) => t.title)}</i>; }',
};
for (const [name, text] of Object.entries(same)) shapes[`same-${name}`] = { 'R.tsx': Q + text };

/** What R gets: `secret` selected, the codes said in R, or `quiet`. */
const EXPECTED: Record<string, string> = {
  // (`context-*` hands the provider `todo as never`: the cast is said, TACTIQL1160 remove-never-cast, whatever the context's type.)
  // Typed any: TACTIQL1160 where it is handed, TACTIQL1352 into a package-like place, TACTIQL1096 for a Map of any.
  'registry-any': 'TACTIQL1352',
  'on-any': 'TACTIQL1160',
  'context-any': 'TACTIQL1160',
  'context2-any': 'TACTIQL1160',
  'object-any': 'TACTIQL1160',
  'setter-any': 'TACTIQL1160',
  'map-any': 'TACTIQL1096',
  'proto-any': 'TACTIQL1160',
  'iface-any': 'TACTIQL1352',
  'global-any': 'TACTIQL1160',
  'member-any': 'TACTIQL1160',
  // unknown and object say as little as any; a method or member another module may replace is no body the compiler knows.
  'registry-unknown': 'TACTIQL1352',
  'on-unknown': 'TACTIQL1352',
  'context-unknown': 'TACTIQL1160',
  'context2-unknown': 'TACTIQL1160',
  'object-unknown': 'TACTIQL1007 TACTIQL1096',
  'setter-unknown': 'TACTIQL1007',
  'map-unknown': 'TACTIQL1096',
  'proto-unknown': 'TACTIQL1096',
  'iface-unknown': 'TACTIQL1352',
  'global-unknown': 'TACTIQL1096',
  'member-unknown': 'TACTIQL1096',
  'registry-obj': 'TACTIQL1352',
  'on-obj': 'TACTIQL1007',
  'context-obj': 'TACTIQL1160',
  'context2-obj': 'TACTIQL1160',
  'object-obj': 'TACTIQL1007 TACTIQL1096',
  'setter-obj': 'TACTIQL1007',
  'map-obj': 'TACTIQL1096',
  'proto-obj': 'TACTIQL1096',
  'iface-obj': 'TACTIQL1352',
  'global-obj': 'TACTIQL1096',
  'member-obj': 'TACTIQL1096',
  // A type that names the field: selected; cast to never on the way, said.
  'registry-row': 'secret',
  'on-row': 'secret',
  'context-row': 'TACTIQL1160',
  'context2-row': 'secret',
  'object-row': 'secret',
  'setter-row': 'secret',
  'map-row': 'secret',
  'proto-row': 'secret',
  'iface-row': 'secret',
  'global-row': 'secret',
  'member-row': 'secret',
  // A record of any key: TACTIQL1013 (or where it is handed on).
  'registry-rec': 'TACTIQL1352',
  'on-rec': 'TACTIQL1007',
  'context-rec': 'TACTIQL1160',
  'context2-rec': 'TACTIQL1013',
  'object-rec': 'TACTIQL1013',
  'setter-rec': 'TACTIQL1007',
  'map-rec': 'TACTIQL1013',
  'proto-rec': 'TACTIQL1013',
  'iface-rec': 'TACTIQL1352',
  'global-rec': 'TACTIQL1013',
  'member-rec': 'TACTIQL1013',
  // A type parameter (any in N): as any.
  'registry-gen': 'TACTIQL1352',
  'on-gen': 'TACTIQL1352',
  'context-gen': 'TACTIQL1160',
  'context2-gen': 'TACTIQL1160',
  'object-gen': 'TACTIQL1160',
  'setter-gen': 'TACTIQL1160',
  'map-gen': 'TACTIQL1096',
  'proto-gen': 'TACTIQL1160',
  'iface-gen': 'TACTIQL1352',
  'global-gen': 'TACTIQL1160',
  'member-gen': 'TACTIQL1160',
  // A container of R's module that is read, handed out or exported: what is read of it is not followed.
  'same-map': 'TACTIQL1096',
  'same-mapUnknown': 'TACTIQL1001',
  'same-mapHanded': 'TACTIQL1096',
  'same-mapObject': 'TACTIQL1096',
  'same-listAny': 'TACTIQL1096',
  'same-exportLater': 'TACTIQL1096',
  'same-analytics': 'quiet',
  'same-setSame': 'quiet',
};

// Both backends: what is said depends on the checker's answers.
describe.each<BackendName>(['typescript', 'tsrs'])('data put where another module reads it, on %s', (backend) => {
  let root: string;
  let result: CheckResult;

  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-holder-shapes-')));
    const write = (name: string, text: string) => {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), text);
    };
    write('schema.graphql', schema);
    write(
      'tsconfig.json',
      JSON.stringify({
        compilerOptions: {
          strict: true,
          target: 'esnext',
          module: 'esnext',
          moduleResolution: 'bundler',
          jsx: 'react-jsx',
          skipLibCheck: true,
          lib: ['esnext', 'dom'],
        },
        include: ['src'],
      }),
    );
    mkdirSync(join(root, 'src'));
    copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
    // React's types, for createContext: without them a context is typed any.
    mkdirSync(join(root, 'node_modules', '@types'), { recursive: true });
    symlinkSync(
      join(import.meta.dirname, '..', 'node_modules', '@types', 'react'),
      join(root, 'node_modules', '@types', 'react'),
    );
    for (const [shape, files] of Object.entries(shapes)) {
      const prefix = shape.replace(/-(\w)/g, (_, c: string) => c.toUpperCase());
      for (const [suffix, text] of Object.entries(files)) write(`src/${prefix}${suffix}`, text.replaceAll('$', prefix));
    }
    const compiler = await Compiler.create(
      resolveConfig({ root, schema: 'schema.graphql', output: 'src/graphql.ts', backend }),
    );
    try {
      result = compiler.check();
    } finally {
      compiler.close();
    }
  }, compileLimit(2));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('selects what the reader reads, or says why it cannot, for each holder and each type', () => {
    const got: Record<string, string> = {};
    for (const shape of Object.keys(shapes)) {
      const file = `${shape.replace(/-(\w)/g, (_, c: string) => c.toUpperCase())}R.tsx`;
      const codes = [
        ...new Set(
          result.diagnostics
            .filter((diagnostic) => diagnostic.file.endsWith(`/${file}`))
            .map((diagnostic) => diagnostic.code),
        ),
      ].sort();
      const document = result.operations
        .filter((operation) => operation.file.endsWith(`/${file}`))
        .map((operation) => operation.document)
        .join('\n');
      got[shape] = codes.length ? codes.join(' ') : /\bsecret\b/.test(document) ? 'secret' : 'quiet';
    }
    expect(got).toEqual(EXPECTED);
  });
});
