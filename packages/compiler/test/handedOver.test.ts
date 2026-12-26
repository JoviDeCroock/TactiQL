/**
 * Data that reaches code by a way no call of the project shows: a class component's methods, which React calls with the
 * props; a function of one of two modules picked at run time. Each is selected, or said; it was neither. And what the check
 * for reads that land in no query (TACTIQL1020) takes for such a way, or for one said already, and is not.
 */
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

const ROW = '<Row todo={first} />';
/** Classes a component renders with a todo: what the class is. */
const CLASSES: Record<string, string> = {
  'componentDidUpdate(prev)':
    'class Row extends Component<{ todo: Todo }> { componentDidUpdate(prev: { todo: Todo }) { log(prev.todo.text); } render() { return <b />; } }',
  'componentDidUpdate, taken apart':
    'class Row extends Component<{ todo: Todo }> { componentDidUpdate(prev: { todo: Todo }) { const { text } = prev.todo; log(text); } render() { return <b />; } }',
  'componentDidUpdate, handing it to a function':
    'class Row extends Component<{ todo: Todo }> { componentDidUpdate(prev: { todo: Todo }) { show(prev.todo); } render() { return <b />; } }\nfunction show(todo: Todo) { log(todo.text); }',
  'componentDidUpdate as a field':
    'class Row extends Component<{ todo: Todo }> { componentDidUpdate = (prev: { todo: Todo }) => { log(prev.todo.text); }; render() { return <b />; } }',
  'shouldComponentUpdate(next)': `class Row extends Component<{ todo: Todo }> { shouldComponentUpdate(next: { todo: Todo }) { return next.todo.text !== ''; } render() { return <b />; } }`,
  getSnapshotBeforeUpdate:
    'class Row extends Component<{ todo: Todo }> { getSnapshotBeforeUpdate({ todo }: { todo: Todo }) { return todo.text; } render() { return <b />; } }',
  getDerivedStateFromProps:
    'class Row extends Component<{ todo: Todo }> { static getDerivedStateFromProps(props: { todo: Todo }) { return { text: props.todo.text }; } render() { return <b />; } }',
  UNSAFE_componentWillReceiveProps:
    'class Row extends Component<{ todo: Todo }> { UNSAFE_componentWillReceiveProps(next: Readonly<{ todo: Todo }>) { log(next.todo.text); } render() { return <b />; } }',
  'render(props), as Preact calls it':
    'class Row extends Component<{ todo: Todo }> { render({ todo }: { todo: Todo } = this.props) { return <b>{todo.text}</b>; } }',
  'a class expression':
    'const Row = class extends Component<{ todo: Todo }> { componentDidUpdate(prev: { todo: Todo }) { log(prev.todo.text); } render() { return <b />; } };',
  'Component under another name':
    'class Row extends Base<{ todo: Todo }> { componentDidUpdate(prev: { todo: Todo }) { log(prev.todo.text); } render() { return <b />; } }',
  'a class of the project between':
    'class Logged<P> extends Component<P> {}\nclass Row extends Logged<{ todo: Todo }> { componentDidUpdate(prev: { todo: Todo }) { log(prev.todo.text); } render() { return <b />; } }',
};
/** Of the modules `Short` (its `line` reads the author's name, its `Row` too) and `Long` (`text`), one picked at run time: selected. */
const PICKED: Record<string, readonly [body: string, shown: string]> = {
  'by a condition': ['const format = long ? Long : Short;', '{format.line(first)}'],
  'by a condition, in place': ['', '{(long ? Long : Short).line(first)}'],
  'by a condition, taken apart': ['const { line } = long ? Long : Short;', '{line(first)}'],
  'by a condition, under another name': [
    'const one = long ? Long : Short; const format = one;',
    '{format.line(first)}',
  ],
  'by a condition, handed on': ['const format = long ? Long : Short;', '{[first].map(format.line)}'],
  'by a key of an object': [
    'const formats = { short: Short, long: Long };',
    `{formats[long ? 'long' : 'short'].line(first)}`,
  ],
  'out of a Map, by a key written there': [
    `const formats = new Map([['short', Short], ['long', Long]]);`,
    `{formats.get(long ? 'long' : 'short')!.line(first)}`,
  ],
  'out of a Map': [
    `const formats = new Map<string, typeof Short>([['short', Short], ['long', Long]]);`,
    '{formats.get(key)!.line(first)}',
  ],
  'out of a list': ['const formats = [Short, Long];', '{formats[long ? 1 : 0]!.line(first)}'],
  'each of a list': ['', '{[Short, Long].map((format) => format.line(first))}'],
  'a function of one module, by a key': ['', `{Both[long ? 'text' : 'name'](first)}`],
  'a component by a condition': ['const Kind = long ? Long : Short;', '<Kind.Row todo={first} />'],
  'a component taken out by a key': [
    `const { Row } = { short: Short, long: Long }[long ? 'long' : 'short'];`,
    '<Row todo={first} />',
  ],
};
/** A function a hook of the project memoizes and returns, called by the component: its own `text` and author's name, selected. */
const MEMOIZED: Record<string, string> = {
  useCallback: 'function useLine() { return useCallback((t: Todo) => t.text + t.author?.name, []); }',
  'useCallback, in an arrow': 'const useLine = () => useCallback((t: Todo) => t.text + t.author?.name, []);',
  useMemo: 'function useLine() { return useMemo(() => (t: Todo) => t.text + t.author?.name, []); }',
  'useMemo, in a block':
    'function useLine() { return useMemo(() => { return (t: Todo) => t.text + t.author?.name; }, []); }',
  'one of two':
    'function useLine() { const long = useLong(); return useCallback(long ? (t: Todo) => t.text : (t: Todo) => t.author?.name, [long]); }\ndeclare function useLong(): boolean;',
};
/** What another component with an error (data typed any) calls its own names: nothing to do with a `const names` elsewhere. */
const NAMES: Record<string, string> = {
  'a const of the same name':
    'const names = todos.map((todo) => String((todo as any)[column])); return <p>{names.join(sep)}</p>;',
  'a member of the same name':
    'const list = todos.map((todo) => String((todo as any)[column])); return <p>{list.join(sep)}{page.names.length}</p>;',
  'a call of the same package':
    'const list = todos.map((todo) => String((todo as any)[column])); const as = useStore({} as Store<{ rows: string[] }>, useShallow((state) => state.rows.join())); return <p>{list.join(as)}</p>;',
  'taken out of an object':
    'const { names } = useMemo(() => ({ names: todos.map((todo) => String((todo as any)[column])) }), [todos, column]); return <p>{names.join(sep)}</p>;',
};
/** The same, in ways the compiler does not follow: said. */
const PICKED_UNSEEN: typeof PICKED = {
  'by an assignment': ['let format: typeof Short = Short; if (long) format = Long;', '{format.line(first)}'],
  'out of the entries of an object': ['const entry = Object.entries({ Short, Long })[0]!;', '{entry[1].line(first)}'],
};
/** State a hook keeps and hands out what sets it: where only one field is read of it, that was neither selected nor said. */
const HELD: Record<string, string> = {
  'in a list':
    "function useDraft(todo: Todo) { const [draft, setDraft] = useState(todo); return [draft, (patch: Partial<Todo>) => setDraft((was) => ({ ...was, ...patch }))] as const; }\nexport function Page() { const [draft, edit] = useDraft(startQuery().todo({ id: 'x' })!); return <p onClick={() => edit({ done: true })}>{draft.text}</p>; }",
  'in an object':
    "function useDraft(todo: Todo) { const [draft, setDraft] = useState(todo); return { draft, edit: (patch: Partial<Todo>) => setDraft({ ...draft, ...patch }) }; }\nexport function Page() { const { draft, edit } = useDraft(startQuery().todo({ id: 'x' })!); return <p onClick={() => edit({ done: true })}>{draft.text}</p>; }",
  'given another object':
    "function useDraft(todo: Todo) { const [draft, setDraft] = useState(todo); return [draft, (patch: Partial<Todo>) => setDraft((was) => ({ ...was, ...patch }))] as const; }\nexport function Page() { const other = startQuery().todo({ id: 'y' })!; const [draft, edit] = useDraft(startQuery().todo({ id: 'x' })!); return <p onClick={() => edit(other)}>{draft.text}</p>; }",
};
/** Right code. */
const CLEAN: Record<string, string> = {
  'an entry of a Map no one gets': `const lines = new Map([['short', (t: Todo) => t.text], ['long', (t: Todo) => t.author?.name ?? '']]);\nexport function Page() { const first = startQuery().todo({ id: 'x' })!; return <p>{lines.get('short')?.(first)}{lines.has('long')}</p>; }`,
  'a function with a namespace beside it':
    'export function Box({ todo }: { todo: Todo }) { return <p>{todo.text}</p>; }\nexport namespace Box { export const kind = 1; }\nexport const Page = () => null;',
  'a component a namespace has': `export function Card({ todo }: { todo: Todo }) { return <p>{todo.text}</p>; }\nexport namespace Card { export const Header = Short.Row; }\nexport function Page() { const first = startQuery().todo({ id: 'x' })!; return <Card.Header todo={first} />; }`,
  'a member no one uses of an object under another name': `const short = { line: (t: Todo) => t.text, Row: ({ todo }: { todo: Todo }) => <b>{todo.done}</b> };\nconst long = { line: (t: Todo) => t.author?.name, Row: ({ todo }: { todo: Todo }) => <b>{todo.text}</b> };\nexport function Page({ is }: { is: boolean }) { const first = startQuery().todo({ id: 'x' })!; const format = is ? long : short; return <p>{format.line(first)}</p>; }`,
  'one of two objects, by || and &&': `const short = { line: (t: Todo) => t.text };\nconst long = { line: (t: Todo) => t.author?.name };\nexport function Page({ is }: { is: boolean }) { const first = startQuery().todo({ id: 'x' })!; return <p>{((is && long) || short).line(first)}</p>; }`,
  'a class that reads no data in what React calls': `class Row extends Component<{ n: number }> { componentDidUpdate(prev: { n: number }) { log(prev.n); } render() { return <b>{this.props.n}</b>; } }\nexport function Page() { const first = startQuery().todo({ id: 'x' })!; return <Row n={first.text.length} />; }`,
};
const files: [string, string][] = [
  ...Object.entries(CLASSES).map(([name, written]): [string, string] => [
    name,
    `${written}\nexport function Page() { const first = startQuery().todo({ id: 'x' })!; return ${ROW}; }`,
  ]),
  ...Object.entries({ ...PICKED, ...PICKED_UNSEEN }).map(([name, [body, shown]]): [string, string] => [
    name,
    `export function Page({ long, key }: { long: boolean; key: string }) { const first = startQuery().todo({ id: 'x' })!; ${body} return <p>${shown}</p>; }`,
  ]),
  ...Object.entries({ ...CLEAN, ...HELD }),
  ...Object.entries(MEMOIZED).map(([name, written]): [string, string] => [
    name,
    `${written}\nexport function Page() { const first = startQuery().todo({ id: 'x' })!; const line = useLine(); return <p>{line(first)}</p>; }`,
  ]),
];
const fileOf = (name: string) => `case${files.findIndex(([each]) => each === name)}.tsx`;
const REACT = `declare module 'react' { export class Component<P = {}, S = {}> { constructor(props: P); props: Readonly<P>; state: Readonly<S>; setState(next: Partial<S>): void; forceUpdate(): void; render(): unknown; } export function useCallback<T extends Function>(callback: T, deps: readonly unknown[]): T; export function useState<S>(first: S | (() => S)): [S, (next: S | ((state: S) => S)) => void]; export function useMemo<T>(make: () => T, deps: readonly unknown[]): T; }
declare namespace JSX { interface Element { x: 1 } interface ElementClass { render(...args: any[]): unknown } interface ElementAttributesProperty { props: {} } interface IntrinsicElements { [name: string]: any } }`;

function project(sources: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-handed-')));
  mkdirSync(join(root, 'src'));
  copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
  for (const name of ['schema.graphql', 'tsconfig.json'])
    copyFileSync(join(import.meta.dirname, 'fixtures', 'app', name), join(root, name));
  for (const [name, text] of Object.entries({ 'react.d.ts': REACT, ...sources }))
    writeFileSync(join(root, 'src', name), text);
  return root;
}

describe.each<BackendName>(['typescript', 'tsrs'])('data handed over by no call of the project, on %s', (backend) => {
  let root: string;
  let registry: string;
  let stores: string;
  let checked: ReturnType<Compiler['check']>;
  const said: Record<string, string[]> = {};
  beforeAll(async () => {
    root = project({
      'short.tsx': `import type { Todo } from './graphql';\nexport const line = (t: Todo) => t.author?.name ?? '';\nexport function Row({ todo }: { todo: Todo }) { return <b>{todo.author?.name}</b>; }`,
      'long.tsx': `import type { Todo } from './graphql';\nexport const line = (t: Todo) => t.text;\nexport function Row({ todo }: { todo: Todo }) { return <b>{todo.text}</b>; }`,
      'both.ts': `import type { Todo } from './graphql';\nexport const text = (t: Todo) => t.text;\nexport function name(t: Todo) { return t.author?.name ?? ''; }`,
      ...Object.fromEntries(
        files.map(([name, text]) => [
          fileOf(name),
          `import { Component, Component as Base, useCallback, useMemo, useState } from 'react';
import { startQuery, type Todo } from './graphql';
import * as Short from './short';
import * as Long from './long';
import * as Both from './both';
declare function log(value: unknown): void;
${text}
`,
        ]),
      ),
    });
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
    try {
      checked = compiler.check();
    } finally {
      compiler.close();
    }

    // A registry whose keys another module adds, and a module beside it that puts data into a parameter of the name the
    // registry keeps its functions in.
    registry = project({
      'registry.ts': `export interface Kinds {}
const table: { [K in keyof Kinds]?: (value: Kinds[K]) => string } = {};
export function register<K extends keyof Kinds>(kind: K, show: (value: Kinds[K]) => string) { (table as any)[kind] = show; }
export function render<K extends keyof Kinds>(kind: K, value: Kinds[K]) { return (table as any)[kind](value) as string; }`,
      'plugin.ts': `import type { Todo } from './graphql';
import { register } from './registry';
declare module './registry' { interface Kinds { todo: Todo } }
register('todo', (todo) => todo.text);`,
      'Page.tsx': `import { startQuery } from './graphql';
import { render } from './registry';
import './plugin';
export function Page() { const first = startQuery().todo({ id: 'x' })!; return <p>{render('todo', first)}</p>; }`,
    });
    const second = await Compiler.create(resolveConfig({ root: registry, schema: 'schema.graphql', backend }));
    try {
      const codes = () =>
        second
          .check()
          .diagnostics.map((diagnostic) => `${diagnostic.file.split('/').at(-1)} ${diagnostic.code}`)
          .sort();
      said.alone = codes();
      const rows = join(registry, 'src', 'rows.ts');
      writeFileSync(
        rows,
        `import type { Todo } from './graphql';\nexport function put(table: Record<string, Todo>, todo: Todo) { table[todo.id] = todo; }`,
      );
      second.update({ created: [rows] });
      said.beside = codes();
    } finally {
      second.close();
    }
    // Names kept by a selector that is handed on, and an error in another component that has names of its own.
    stores = project({
      'stores.d.ts': `declare module 'stores' {
  export interface Store<T> { get(): T }
  export function createStore<T>(make: () => T): Store<T>;
  export function useStore<T, U>(store: Store<T>, pick: (state: T) => U): U;
  export function useShallow<S, U>(pick: (state: S) => U): (state: S) => U;
}`,
      'format.ts': `export const sep = ', ';`,
      'Authors.tsx': `import { useMemo } from 'react';
import { createStore, useStore, useShallow } from 'stores';
import { startQuery, type Todo } from './graphql';
import { sep } from './format';
export function Authors() {
  const todos = startQuery().todos({ limit: 2 });
  const store = useMemo(() => createStore<{ rows: readonly Todo[] }>(() => ({ rows: todos })), [todos]);
  const names = useStore(store, useShallow((state) => state.rows.map((row) => row.author?.name ?? '')));
  return <p>{names.join(sep)}</p>;
}`,
      'Tags.tsx': '',
    });
    const third = await Compiler.create(resolveConfig({ root: stores, schema: 'schema.graphql', backend }));
    try {
      const tags = join(stores, 'src', 'Tags.tsx');
      for (const [name, body] of Object.entries(NAMES)) {
        writeFileSync(
          tags,
          `import { useMemo } from 'react';
import { useShallow, useStore, type Store } from 'stores';
import { startQuery } from './graphql';
import { sep } from './format';
export function Tags({ column, page }: { column: string; page: { names: string[] } }) {
  const todos = startQuery().todos({ limit: 3 });
  ${body}
}`,
        );
        third.update({ changed: [tags] });
        said[name] = third
          .check()
          .diagnostics.map((diagnostic) => `${diagnostic.file.split('/').at(-1)} ${diagnostic.code}`)
          .sort();
      }
    } finally {
      third.close();
    }
  }, compileLimit(6));
  afterAll(() => {
    for (const each of [root, registry, stores]) if (each) rmSync(each, { recursive: true, force: true });
  });
  const errors = (name: string) =>
    checked.diagnostics.filter((diagnostic) => diagnostic.file.endsWith(`/${fileOf(name)}`));
  const documents = (name: string) =>
    checked.operations
      .filter((operation) => operation.file?.endsWith(`/${fileOf(name)}`))
      .map((operation) => operation.document)
      .join(' ')
      .replace(/\s+/g, ' ');

  it.each(Object.keys(CLASSES))('says once that the props of a class component are not followed: %s', (name) => {
    const found = errors(name);
    expect(found.map((diagnostic) => `${diagnostic.code}[${diagnostic.recipe}]`)).toEqual([
      'TACTIQL1001[function-component]',
    ]);
    expect(found[0]!.message).toMatch(/^"(Row|This class)" is a class component/);
    expect(found[0]!.message).toContain('({ todo }: { todo: Todo })');
  });

  it.each(Object.keys(PICKED))('selects what the function of either module reads: %s', (name) => {
    expect(errors(name).map((diagnostic) => diagnostic.message)).toEqual([]);
    expect(documents(name)).toMatch(/\btext\b/);
    expect(documents(name)).toMatch(/author \{ __typename (id )?name/);
  });

  it.each(Object.keys(MEMOIZED))('selects what a function a hook memoizes and returns reads: %s', (name) => {
    expect(errors(name).map((diagnostic) => diagnostic.message)).toEqual([]);
    expect(documents(name)).toMatch(/\btext\b/);
    expect(documents(name)).toMatch(/author \{ __typename (id )?name/);
  });

  it.each(Object.keys(PICKED_UNSEEN))('says it cannot tell which module it is: %s', (name) => {
    expect(errors(name).map((diagnostic) => diagnostic.code)).toEqual(['TACTIQL1055']);
  });

  it.each(Object.keys(HELD))('says that what a hook hands out may set its state: %s', (name) => {
    expect(errors(name).map((diagnostic) => `${diagnostic.code}[${diagnostic.recipe}]`)).toEqual([
      'TACTIQL1001[keep-the-id]',
    ]);
    expect(errors(name)[0]!.message).toContain(
      '"useDraft" may return what a function written in it is given ("patch", at ',
    );
  });

  it.each(Object.keys(CLEAN))('says nothing of %s', (name) => {
    expect(errors(name).map((diagnostic) => diagnostic.message)).toEqual([]);
  });

  it('says a read that lands in no query, whatever another module calls its parameters', () => {
    expect(said.alone).toEqual(['plugin.ts TACTIQL1020']);
    expect(said.beside).toEqual(['plugin.ts TACTIQL1020', 'rows.ts TACTIQL1007']);
  });

  it.each(Object.keys(NAMES))('says a read that lands in no query beside an error in another component: %s', (name) => {
    expect(said[name]).toEqual(['Authors.tsx TACTIQL1020', 'Tags.tsx TACTIQL1160']);
  });
});
