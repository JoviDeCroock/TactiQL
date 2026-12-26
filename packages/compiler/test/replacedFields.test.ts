/**
 * A copy that writes a field anew (`{ ...todo, author: other.author }`): what is read of that field is the other value's,
 * so it is selected there. It was selected on the data copied only, and nothing was said: `author.name` was missing at run
 * time. Handed to a function or a component, whose fragment is spread on the data copied, it is an error; so is data a call
 * writes into an object that is there already (`Object.assign(draft, { author })`, lodash's `merge`).
 */
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

/** A function of a package that hands its caller's function a draft of what it is given, and gives back the draft. */
const DRAFT = `import { edit } from 'drafts';\n`;
/** Programs that read a field of `first`, another todo, through a copy of an item of `list`: the body, and what stands before it. */
const FOLLOWED: Record<string, readonly [body: string, before?: string]> = {
  'a copy read directly': [`const t = list[0]!; const c = { ...t, author: first.author }; return c.author?.name;`],
  'a copy taken apart': [
    `const t = list[0]!; const c = { ...t, author: first.author }; const { author } = c; return author?.name;`,
  ],
  'a copy taken apart where it is written': [
    `const { author, text } = { ...list[0]!, author: first.author }; return [author?.name, text];`,
  ],
  'a copy taken apart where it is written, in a list': [
    `const [{ author }] = [{ ...list[0]!, author: first.author }]; return author?.name;`,
  ],
  'a copy taken apart where it is written, with a default and a rest': [
    `const { author = null, ...rest } = { ...list[0]!, author: first.author }; return [author?.name, rest.text];`,
  ],
  'a copy taken apart with a rest': [
    `const t = list[0]!; const c = { ...t, author: first.author }; const { author, ...rest } = c; return [author?.name, rest.text];`,
  ],
  'Object.assign onto an empty object': [
    `const t = list[0]!; const c = Object.assign({}, t, { author: first.author }); return c.author?.name;`,
  ],
  'a key written in brackets': [
    `const t = list[0]!; const c: Todo = { ...t, ['author']: first.author }; return c.author?.name;`,
  ],
  'a shorthand': [`const t = list[0]!; const { author } = first; const c = { ...t, author }; return c.author?.name;`],
  'a field of a copied field': [
    `const t = list[0]!; const c = { ...t, author: { ...t.author!, todos: first.author!.todos } }; return c.author.todos.map((x) => x.text);`,
  ],
  'a copy a function inside makes': [
    `function copy(t: Todo) { return { ...t, author: first.author }; }\nreturn copy(list[0]!).author?.name;`,
  ],
  'a copy another function makes of what it is given': [
    `return copy(list[0]!, first).author?.name;`,
    `function copy(t: Todo, by: Todo) { return { ...t, author: by.author }; }\n`,
  ],
  'a getter of the copy': [`const c = { ...list[0]!, get author() { return first.author; } }; return c.author?.name;`],
  'a field put over it only sometimes': [
    `const c = { ...list[0]!, ...(key ? { author: first.author } : {}) }; return c.author?.name;`,
  ],
  'a field written as one of two': [
    `const c = { ...list[0]!, author: key ? first.author : list[0]!.author }; return c.author?.name;`,
  ],
  'a copy or the data itself': [
    `const c = key ? { ...list[0]!, author: first.author } : list[1]!; return c.author?.name;`,
  ],
  'a list put in a copied field': [
    `const c = { ...list[0]!, author: { ...list[0]!.author!, todos: [first] } }; return c.author.todos.map((each) => each.author?.name);`,
  ],
  'copies a hook of the app makes': [
    `const rows = useRows(list, first); return rows[0]?.author?.name;`,
    `function useRows(list: readonly Todo[], by: Todo) { return list.map((t) => ({ ...t, author: by.author })); }`,
  ],
  'copies in an object by key': [
    `const by = Object.fromEntries(list.map((t) => [t.id, { ...t, author: first.author }])); return by[key]?.author?.name;`,
  ],
  'copies in a Set': [
    `const all = new Set(list.map((t) => ({ ...t, author: first.author }))); return [...all].map((each) => each.author?.name);`,
  ],
  'a copy kept in a ref': [
    `const kept = useRef<Todo | null>(null); kept.current = { ...list[0]!, author: first.author }; return kept.current?.author?.name;`,
  ],
  'a copy awaited': [
    `const kept = Promise.resolve({ ...list[0]!, author: first.author }); return async () => (await kept).author?.name;`,
  ],
  'two fields, one of them its own': [
    `const c = { ...first, author: first.author, comments: list[0]!.comments }; return [c.comments.length, c.author?.name];`,
  ],
  'copies mapped': [`return list.map((t) => ({ ...t, author: first.author })).map((r) => r.author?.name);`],
  'copies mapped and taken apart': [
    `return list.map((t) => ({ ...t, author: first.author })).map(({ author }) => author?.name);`,
  ],
  'copies mapped to the field': [
    `return list.map((t) => ({ ...t, author: first.author })).map((r) => r.author).map((a) => a?.name);`,
  ],
  'the first of the copies': [
    `const [a] = list.map((t): Todo => ({ ...t, author: first.author })); return a?.author?.name;`,
  ],
  'a field of a copied field, mapped': [
    `const out = list.map((t): Todo => ({ ...t, author: { ...t.author!, todos: first.author!.todos } })); return out.map((r) => r.author?.todos.map((x) => x.author?.name));`,
  ],
  'copies pushed in a loop': [
    `const out: Todo[] = []; for (const t of list) out.push({ ...t, author: first.author }); return out.map((r) => r.author?.name);`,
  ],
  'one of the copies pushed': [
    `const out: Todo[] = []; for (const t of list) out.push({ ...t, author: first.author }); return out[0]?.author?.name;`,
  ],
  'copies of a function, pushed': [
    `const out: Todo[] = []; for (const t of list) out.push(copy(t, first)); return out.map((r) => r.author?.name);`,
    `function copy(t: Todo, by: Todo): Todo { return { ...t, author: by.author }; }\n`,
  ],
  'copies sorted, filtered and picked': [
    `const out: Todo[] = []; for (const t of list) out.push({ ...t, author: first.author }); return out.toSorted((a, b) => a.text.localeCompare(b.text)).filter((r) => r.done).at(0)?.author?.name;`,
  ],
  'copies put at an index': [
    `const out: Todo[] = []; list.forEach((t, i) => { out[i] = { ...t, author: first.author }; }); return out.map((r) => r.author?.name);`,
  ],
  'one item of a copied list replaced': [
    `const out = [...list]; out[0] = { ...out[0]!, author: first.author }; return out.map((r) => r.author?.name);`,
  ],
  'a let set to its own copy': [`let c: Todo = list[0]!; c = { ...c, author: first.author }; return c.author?.name;`],
  'a list set to copies of its items': [
    `let rows = [...list]; rows = rows.map((t) => ({ ...t, author: first.author })); return rows.map((r) => r.author?.name);`,
  ],
  'copies pushed in a reduce': [
    `return list.reduce((out: Todo[], t) => { out.push({ ...t, author: first.author }); return out; }, []).map((r) => r.author?.name);`,
  ],
  'copies spread in a reduce': [
    `return list.reduce((out: Todo[], t) => [...out, { ...t, author: first.author }], []).map((r) => r.author?.name);`,
  ],
  'copies in a map': [
    `const by = new Map<string, Todo>(); for (const t of list) by.set(t.id, { ...t, author: first.author }); return by.get(key)?.author?.name;`,
  ],
  'the values of a record': [
    `const by: Record<string, Todo> = {}; for (const t of list) by[t.id] = { ...t, author: first.author }; return Object.values(by).map((r) => r.author?.name);`,
  ],
  'a record read by key': [
    `const by: Record<string, Todo> = {}; for (const t of list) by[t.id] = { ...t, author: first.author }; return by[key]?.author?.name;`,
  ],
  'lists in a record': [
    `const by: Record<string, Todo[]> = {}; for (const t of list) (by[t.id] ??= []).push({ ...t, author: first.author }); return by[key]?.map((r) => r.author?.name);`,
  ],
  'a copy kept in state': [
    `const [s, setS] = useState<Todo | null>(null); return <b onClick={() => setS({ ...list[0]!, author: first.author })}>{s?.author?.name}</b>;`,
    `\n`,
  ],
  'Object.assign in a function': [
    'return withAuthor(list[0]!, first).author?.name;',
    'function withAuthor(t: Todo, o: Todo): Todo { return Object.assign({}, t, { author: o.author }); }\n',
  ],
  'Object.assign in a function, held there': [
    'return withAuthor(list[0]!, first.author).author?.name;',
    "const withAuthor = (t: Todo, a: Todo['author']) => { const next = Object.assign({}, t, { author: a }); return next; };\n",
  ],
  'Object.assign in a function, of a list': [
    'return withAuthors(list, first.author)[0]?.author?.name;',
    "const withAuthors = (ts: readonly Todo[], a: Todo['author']) => ts.map((t) => Object.assign({}, t, { author: a }));\n",
  ],
  'a list a function gives of a copy': [
    'return withAuthor(list[0]!, first.author)[0]!.author?.name;',
    "const withAuthor = (t: Todo, a: Todo['author']) => [{ ...t, author: a }];\n",
  ],
  'a Map a function gives of copies': [
    'return withAuthors(list, first.author).get(key)?.author?.name;',
    "const withAuthors = (ts: readonly Todo[], a: Todo['author']) => new Map(ts.map((t) => [t.id, { ...t, author: a }] as const));\n",
  ],
  'copies a function pushes': [
    'return withAuthors(list, first.author)[0]?.author?.name;',
    "const withAuthors = (ts: readonly Todo[], a: Todo['author']) => { const out: Todo[] = []; for (const t of ts) out.push({ ...t, author: a }); return out; };\n",
  ],
  'a function that calls one that copies': [
    'return again(list[0]!, first).author?.name;',
    'const withAuthor = (t: Todo, o: Todo): Todo => Object.assign({}, t, { author: o.author });\nconst again = (t: Todo, o: Todo) => withAuthor(t, o);\n',
  ],
};
const REPORTED: typeof FOLLOWED = {
  'a component': [
    `const t = list[0]!; const c = { ...t, author: first.author }; return <Row todo={c} />;`,
    `function Row({ todo }: { todo: Todo }) { return <li>{todo.author?.name}</li>; }\n`,
  ],
  'a function': [
    `return list.map((t) => name({ ...t, author: first.author }));`,
    `function name(todo: Todo) { return todo.author?.name; }\n`,
  ],
  'a field assigned to a copy': [
    `const t = list[0]!; const c = { ...t }; c.author = first.author; return c.author?.name;`,
  ],
  'a component in a map': [
    `return <ul>{list.map((t) => ({ ...t, author: first.author })).map((r) => <Row todo={r} />)}</ul>;`,
    `function Row({ todo }: { todo: Todo }) { return <li>{todo.author?.name}</li>; }\n`,
  ],
  'a component given an item': [
    `const out: Todo[] = []; for (const t of list) out.push({ ...t, author: first.author }); return <Row todo={out[0]!} />;`,
    `function Row({ todo }: { todo: Todo }) { return <li>{todo.author?.name}</li>; }\n`,
  ],
  'a component given what a map holds': [
    `const m = new Map<string, Todo>(); for (const t of list) m.set(t.id, { ...t, author: first.author }); return <Row todo={m.get(key)!} />;`,
    `function Row({ todo }: { todo: Todo }) { return <li>{todo.author?.name}</li>; }\n`,
  ],
  'a component given it in a spread of props': [
    `const p = { todo: { ...list[0]!, author: first.author } }; return <Row {...p} />;`,
    `function Row(props: { todo: Todo }) { return <li>{props.todo.author?.name}</li>; }\n`,
  ],
  'a tag of a template': [
    'return name`${{ ...list[0]!, author: first.author }}`;',
    `function name(text: TemplateStringsArray, todo: Todo) { return [text[0], todo.author?.name]; }\n`,
  ],
  'a context': [
    `return <Held.Provider value={{ ...list[0]!, author: first.author }}><Read /></Held.Provider>;`,
    `const Held = createContext<Todo | null>(null);\nfunction Read() { return <b>{useContext(Held)?.author?.name}</b>; }\n`,
  ],
  'a context of an object that holds it': [
    `return <Held.Provider value={{ todo: { ...list[0]!, author: first.author } }}><Read /></Held.Provider>;`,
    `const Held = createContext<{ todo: Todo } | null>(null);\nfunction Read() { return <b>{useContext(Held)?.todo.author?.name}</b>; }\n`,
  ],
  'functions of another module': [
    `return list.map((t) => withAuthor(t, first)).map(authorOf);`,
    `import { authorOf, withAuthor } from './helpers';\n`,
  ],
  // Written into an object that is there already, by a call: a draft, an argument of a helper, a copy of the component's own.
  'Object.assign onto a draft': [
    `return edit(list[0]!, (d) => { Object.assign(d, { author: first.author }); }).author?.name;`,
    DRAFT,
  ],
  'Object.assign onto an item of a draft': [
    `return edit(list, (d) => { Object.assign(d[0]!, { author: first.author }); })[0]?.author?.name;`,
    DRAFT,
  ],
  'Object.assign onto a part of a draft taken apart': [
    `return edit({ row: list[0]! }, ({ row }) => { Object.assign(row, { author: first.author }); }).row.author?.name;`,
    DRAFT,
  ],
  'Object.assign of a list onto a draft': [
    `return edit(list, (d) => { Object.assign(d, [first]); })[0]?.author?.name;`,
    DRAFT,
  ],
  'Object.assign of an object held in a const': [
    `const patch = { author: first.author }; return edit(list[0]!, (d) => { Object.assign(d, patch); }).author?.name;`,
    DRAFT,
  ],
  'Object.assign in a function of the module': [
    `const c = { ...list[0]! }; give(c, first); return c.author?.name;`,
    `function give(t: Todo, by: Todo) { Object.assign(t, { author: by.author }); }
`,
  ],
  'Object.assign in a callback of a list': [
    `const c = { ...list[0]! }; [c].forEach((each) => { Object.assign(each, { author: first.author }); }); return c.author?.name;`,
  ],
  'Object.assign in a function that gives it back': [
    `const give = (t: Todo) => { Object.assign(t, { author: first.author }); return t; }; return give({ ...list[0]! }).author?.name;`,
  ],
  'assign, taken out of Object': [
    `const c = { ...list[0]! }; assign(c, { author: first.author }); return c.author?.name;`,
    `const { assign } = Object;
`,
  ],
  'Object.defineProperties': [
    `const c = { ...list[0]! }; Object.defineProperties(c, { author: { value: first.author } }); return c.author?.name;`,
  ],
  "lodash's assign": [
    `const c = { ...list[0]! }; assign(c, { author: first.author }); return c.author?.name;`,
    `import { assign } from 'lodash-es';
`,
  ],
  "lodash's merge onto a draft": [
    `return edit(list[0]!, (d) => { merge(d, { author: first.author }); }).author?.name;`,
    `import { merge } from 'lodash-es';
${DRAFT}`,
  ],
  "lodash's defaults, its result used too": [
    `const c = { ...list[0]! }; const next = defaults(c, { author: first.author }); return [c.author?.name, next.id];`,
    `import { defaults } from 'lodash-es';
`,
  ],
  "another library's, for the write alone": [
    `const c = { ...list[0]! }; extend(c, { author: first.author }); return c.author?.name;`,
    `import { extend } from 'extends';
`,
  ],
  "lodash's fill": [
    `const rows = [...list]; fill(rows, first, 1); return rows.map((t) => t.author?.name);`,
    `import { fill } from 'lodash-es';\n`,
  ],
  "lodash's fill of a draft": [
    `return edit(list, (d) => { fill(d, first, 1); }).map((t) => t.author?.name);`,
    `import { fill } from 'lodash-es';\n${DRAFT}`,
  ],
};
/** Handed whole, spread into the object of a call of a package that takes any object and gives back none of it: it may read any field. */
const WHOLE: Record<string, string> = {
  'a spread': `return t('title', { ...first });`,
  'a spread beside a member of its own': `return t('title', { ...first, count: 1 });`,
  'a spread with a field written anew': `return t('title', { ...first, text: 'x' });`,
  'a copy held in a const': `const values = { ...first }; return t('title', values);`,
  'the data itself': `return t('title', first);`,
};
/** Copies whose object fields nothing reads: neither they nor their keys are fetched. */
const NARROW: Record<string, readonly [body: string, before?: string]> = {
  state: [`const [s] = useState({ ...first }); return s.text;`],
  'a ref': [`const s = useRef({ ...first, n: 1 }); return s.current.text;`],
  "lodash's pick": [`return pick({ ...first }, ['text']).text;`, `import { pick } from 'lodash-es';\n`],
};
/** The same calls where they write no data into what is there, or give a copy. */
const CLEAN: Record<string, readonly [body: string, before?: string]> = {
  'plain values onto a draft': [
    `return edit(list[0]!, (d) => { Object.assign(d, { text: first.text, done: true }); }).text;`,
    DRAFT,
  ],
  "lodash's merge into a new object": [
    `return merge({}, list[0]!, { author: first.author }).author?.name;`,
    `import { merge } from 'lodash-es';
`,
  ],
  "lodash's merge of plain values": [
    `const c = { ...list[0]! }; merge(c, { done: true }); return c.author?.name;`,
    `import { merge } from 'lodash-es';
`,
  ],
  "another library's copy": [
    `return extend(list[0]!, { author: first.author }).author?.name;`,
    `import { extend } from 'extends';
`,
  ],
  "lodash's fill of plain values": [
    `const rows = [1, 2]; fill(rows, 3); return [rows, first.author?.name];`,
    `import { fill } from 'lodash-es';\n`,
  ],
  'a record a reduce fills': [
    `return list.reduce((by, t) => Object.assign(by, { [t.id]: t }), {} as Record<string, Todo>)[key]?.author?.name;`,
  ],
};
const cases = [
  ...Object.entries({ ...FOLLOWED, ...REPORTED, ...CLEAN, ...NARROW }),
  ...Object.entries(WHOLE).map(([name, body]): [string, readonly [string, string]] => [
    name,
    [body, `import { t } from 'translate';\n`],
  ]),
];
const fileOf = (name: string) => `case${cases.findIndex(([each]) => each === name)}.tsx`;

describe.each<BackendName>(['typescript', 'tsrs'])('a copy with a field written anew, on %s', (backend) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-replaced-')));
  let checked: ReturnType<Compiler['check']>;
  beforeAll(async () => {
    mkdirSync(join(root, 'src'));
    copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
    for (const name of ['schema.graphql', 'tsconfig.json'])
      copyFileSync(join(import.meta.dirname, 'fixtures', 'app', name), join(root, name));
    writeFileSync(
      join(root, 'src', 'jsx.d.ts'),
      `declare module 'react' { export function useState<S>(first: S | (() => S)): [S, (next: S | ((state: S) => S)) => void]; export function useRef<T>(first: T): { current: T };
  export interface Context<T> { Provider(props: { value: T; children?: unknown }): JSX.Element }
  export function createContext<T>(first: T): Context<T>; export function useContext<T>(context: Context<T>): T; }
declare namespace JSX { interface Element { x: 1 } interface IntrinsicElements { [name: string]: any } }`,
    );
    writeFileSync(
      join(root, 'src', 'helpers.ts'),
      `import type { Todo } from './graphql';
export const withAuthor = (todo: Todo, by: Todo): Todo => ({ ...todo, author: by.author });
export const authorOf = (todo: Todo) => todo.author?.name;
`,
    );
    const packages = {
      'lodash-es':
        'export function assign<TObject, TSource>(object: TObject, source: TSource): TObject & TSource;\n' +
        'export function merge<TObject, TSource>(object: TObject, source: TSource): TObject & TSource;\n' +
        'export function merge<TObject, TSource1, TSource2>(object: TObject, source1: TSource1, source2: TSource2): TObject & TSource1 & TSource2;\n' +
        'export function fill<T>(array: any[], value: T): T[];\n' +
        'export function fill<T, U>(array: ArrayLike<U>, value: T, start?: number, end?: number): (T | U)[];\n' +
        'export function pick<T extends object, U extends keyof T>(object: T, props: U[]): Pick<T, U>;\n' +
        'export function defaults<TObject, TSource>(object: TObject, source: TSource): NonNullable<TSource & TObject>;\n',
      extends: 'export function extend<A, B>(target: A, source: B): A & B;\n',
      translate:
        'type Options = { count?: number } & { [key: string]: any };\nexport function t<Key extends string, T extends Options>(key: Key, options: T): string;\n',
      drafts:
        'export type Draft<T> = { -readonly [K in keyof T]: T[K] };\nexport function edit<T>(from: T, recipe: (draft: Draft<T>) => void): T;\n',
    };
    for (const [name, types] of Object.entries(packages)) {
      mkdirSync(join(root, 'node_modules', name), { recursive: true });
      writeFileSync(
        join(root, 'node_modules', name, 'package.json'),
        JSON.stringify({ name, version: '1.0.0', types: 'index.d.ts' }),
      );
      writeFileSync(join(root, 'node_modules', name, 'index.d.ts'), types);
    }
    for (const [name, [body, before = '']] of cases) {
      writeFileSync(
        join(root, 'src', fileOf(name)),
        `import { createContext, useContext, useRef, useState } from 'react';
import { startQuery, type Todo } from './graphql';
${before}
export function Page({ id: key }: { id: string }) {
  const first = startQuery().todo({ id: 'x' })!;
  const list = startQuery().todos({ limit: 5 });
  ${body}
}
`,
      );
    }
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
    try {
      checked = compiler.check();
    } finally {
      compiler.close();
    }
  }, compileLimit(5));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const errors = (name: string) =>
    checked.diagnostics
      .filter((diagnostic) => diagnostic.file.endsWith(`/${fileOf(name)}`))
      .map((diagnostic) => diagnostic.code);

  it.each(Object.keys(FOLLOWED))('selects what is read of the field where its value comes from: %s', (name) => {
    expect(errors(name)).toEqual([]);
    const document = checked.operations
      .filter((operation) => operation.file?.endsWith(`/${fileOf(name)}`))
      .map((operation) => operation.document)
      .join(' ')
      .replace(/\s+/g, ' ');
    // `todo(id: "x") { ... author { ... name | todos { ... } } }`, up to the next field of the query.
    const first = document.slice(
      document.indexOf('todo('),
      document.indexOf('todos(') > document.indexOf('todo(') ? document.indexOf('todos(') : undefined,
    );
    expect(first).toMatch(/author (@include\(if: \$key\) )?\{ __typename (id )?(name|todos \{ __typename)/);
  });

  it.each(Object.keys(REPORTED))('says so where the copy is handed on, or the field set later: %s', (name) => {
    expect(errors(name)).toContain('TACTIQL1007');
  });

  it.each(Object.keys(WHOLE))('says that a package may read any field of it: %s', (name) => {
    expect(errors(name)).toEqual(['TACTIQL1352']);
  });

  it.each(Object.keys(NARROW))('fetches no object field nothing reads of a copy: %s', (name) => {
    expect(errors(name)).toEqual([]);
    const document = checked.operations
      .filter((operation) => operation.file?.endsWith(`/${fileOf(name)}`))
      .map((operation) => operation.document)
      .join(' ');
    expect(document).toMatch(/\btext\b/);
    expect(document).not.toMatch(/\b(author|comments)\b/);
  });

  it.each(Object.keys(CLEAN))('says nothing of %s', (name) => {
    expect(errors(name)).toEqual([]);
  });
});
