/**
 * Bindings set from their own value: the accumulator of a `reduce` with several returns, a `let` assigned several times,
 * two that depend on each other. What the checker is asked and what is computed grows with the number of assignments (it
 * tried every order of them: seven early returns took 125,805 requests, five assignments of a list 6.7 s of CPU), and what
 * each of them reaches is selected. One that goes further down the data each time it is set (a loop, a click that sets
 * state) is an error: no query holds what is below its last level.
 */
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { countRequests } from '../bench/app.ts';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

const TODOS = `startQuery().todos({ limit: 5 })`;
const times = (count: number, line: (index: number) => string) => Array.from({ length: count }, (_, index) => line(index)).join('\n  ');

/** Programs by the number of places that set the binding, and the most requests one more place may add. */
const GROWING: Record<string, readonly [program: (count: number) => string, each: number]> = {
  'returns of an accumulator put into': [(count) => `export function page() { return ${TODOS}.reduce((list: Todo[], todo) => {
  ${times(count, (i) => `if (todo.text === '${i}') { list.push(todo); return list; }`)}
  return list; }, []).map((todo) => todo.done); }`, 10],
  'returns of a copied accumulator': [(count) => `export function page() { return ${TODOS}.reduce((list: Todo[], todo) => {
  ${times(count, (i) => `if (todo.text === '${i}') return [...list, todo];`)}
  return list; }, []).map((todo) => todo.done); }`, 10],
  'assignments of a list': [(count) => `export function page() { let rows: readonly Todo[] = ${TODOS};
  ${times(count, (i) => `if (rows.length > ${i}) rows = [...rows, ...rows.filter((row) => row.text === '${i}')];`)}
  return rows.map((todo) => todo.done); }`, 10],
  'assignments of one object': [(count) => `export function page() { let todo = startQuery().todo({ id: 'x' })!;
  ${times(count, (i) => `if (todo.text === '${i}') todo = todo.author?.todos[${i}] ?? todo;`)}
  return todo.done; }`, 10],
};

/** A component with a `first` todo and hooks. */
const page = (body: string) => `import { useReducer, useRef, useState } from 'react';
type Maybe = Todo | null | undefined;
export function Page() { const first = startQuery().todo({ id: 'x' }); ${body} }`;

describe.each<BackendName>(['typescript', 'tsrs'])('a binding set from its own value, on %s', (backend) => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });
  async function compile(program: string) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-self-')));
    roots.push(root);
    mkdirSync(join(root, 'src'));
    copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
    for (const name of ['schema.graphql', 'tsconfig.json']) copyFileSync(join(import.meta.dirname, 'fixtures', 'app', name), join(root, name));
    writeFileSync(join(root, 'src', 'jsx.d.ts'), `declare module 'react' {
  export function useState<S>(first: S | (() => S)): [S, (next: S | ((state: S) => S)) => void];
  export function useReducer<S, A>(reducer: (state: S, action: A) => S, first: S): [S, (action: A) => void];
  export function useRef<T>(first: T): { current: T };
}
declare namespace JSX { interface Element { x: 1 } interface IntrinsicElements { [name: string]: any } }`);
    writeFileSync(join(root, 'src', 'page.tsx'), `import { startQuery, type Todo } from './graphql';\n${program}\n`);
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
    try {
      const counts = countRequests(compiler);
      const result = compiler.check();
      return {
        errors: result.diagnostics.map((diagnostic) => diagnostic.message),
        document: result.operations.map((operation) => operation.document.replace(/\s+/g, ' ')).join('\n'),
        requests: [...counts.values()].reduce((sum, count) => sum + count, 0),
      };
    } finally {
      compiler.close();
    }
  }

  it.each(Object.entries(GROWING))('takes as much work for each of the %s', async (_, [program, each]) => {
    // (Every order of ten assignments is ten million: the compile would not end.)
    const [few, many] = [await compile(program(2)), await compile(program(10))];
    expect(many.errors).toEqual([]);
    expect(many.document).toMatch(/\btext\b/);
    expect(many.document).toMatch(/\bdone\b/);
    expect(many.requests - few.requests).toBeLessThanOrEqual(8 * each);
  }, compileLimit(2));

  it('selects as many levels as there are assignments, one from the other', async () => {
    const { errors, document } = await compile(`export function page() {
  let a = startQuery().todo({ id: 'x' })!, b = a;
  b = a.author!.todos[0]!; a = b.author!.todos[1]!; b = a.author!.todos[2]!;
  return b.text; }`);
    expect(errors).toEqual([]);
    expect(document).toMatch(/(author \{ __typename id todos \{ [^{}]*){3}/);
  }, compileLimit(1));

  it('reads the binding in what is assigned to it, without an error', async () => {
    const { errors, document } = await compile(`export function page(k: number) {
  const list = ${TODOS};
  let todo = startQuery().todo({ id: 'x' })!;
  if (k > 0) todo = list.find((row) => row.id === todo.text) ?? todo;
  if (k > 1) todo = todo.author?.todos[0] ?? todo;
  const rows = list.reduce((found: Todo[], each) => {
    if (each.done) return found.filter((row) => row.text !== each.text);
    return [...found.slice(1), ...each.author!.todos];
  }, []);
  return [todo.done, rows.map((row) => row.tags)]; }`);
    expect(errors).toEqual([]);
    expect(document).toMatch(/\btags\b/);
  }, compileLimit(1));

  it('says what cannot be traced among several assignments', async () => {
    const { errors } = await compile(`declare function other(todo: Todo): Todo;
export function page(k: number) {
  let todo = startQuery().todo({ id: 'x' })!;
  if (k > 0) todo = other(todo);
  if (k > 1) todo = todo.author?.todos[0] ?? todo;
  return todo.done; }`);
    expect(errors).toContainEqual(expect.stringMatching(/other/));
  }, compileLimit(1));

  // Each of these goes down as far as there is data, which no query does: what is below its last level would be missing.
  it.each(Object.entries({
    'a while loop': `export function page() { let todo = startQuery().todo({ id: 'x' }); while (todo?.author?.todos[0]) todo = todo.author.todos[0]; return todo?.text; }`,
    'a for loop': `export function page() { const out: string[] = []; for (let todo: Todo | undefined = ${TODOS}[0]; todo; todo = todo.author?.todos[0]) out.push(todo.text); return out; }`,
    'two bindings in a loop': `export function page() { let a = startQuery().todo({ id: 'x' }), b = a; for (let i = 0; i < 3; i++) { b = a?.author?.todos[0] ?? null; a = b; } return a?.text; }`,
    'a list a level at a time': `export function page() { let level: readonly Todo[] = ${TODOS}; const out: string[] = []; while (level.length) { out.push(...level.map((todo) => todo.text)); level = level.flatMap((todo) => todo.author?.todos ?? []); } return out; }`,
    'a stack': `export function page() { const stack = [...${TODOS}]; const out: string[] = []; for (let todo = stack.pop(); todo; todo = stack.pop()) { out.push(todo.text); stack.push(...todo.author?.todos ?? []); } return out; }`,
    'a reduce': `export function page() { return [1, 2, 3].reduce((todo: Todo | null | undefined, at) => todo?.author?.todos[at], startQuery().todo({ id: 'x' }))?.text; }`,
    'a handler': `export function page() { let todo = startQuery().todo({ id: 'x' }); return { next: () => { todo = todo?.author?.todos[0] ?? null; }, read: () => todo?.text }; }`,
    'a parameter': `function last(todo: Todo | undefined) { while (todo?.author?.todos[0]) todo = todo.author.todos[0]; return todo; }
export function page() { return last(${TODOS}[0])?.text; }`,
    'state set from itself': page(`const [todo, setTodo] = useState<Maybe>(first); return <b onClick={() => setTodo(todo?.author?.todos[0])}>{todo?.text}</b>;`),
    'state set through a const': page(`const [todo, setTodo] = useState<Maybe>(first); const next = todo?.author?.todos[0]; return <b onClick={() => setTodo(next)}>{todo?.text}</b>;`),
    'state an updater sets': page(`const [todo, setTodo] = useState<Maybe>(first); return <b onClick={() => setTodo((was) => was?.author?.todos[0])}>{todo?.text}</b>;`),
    'a path in state': page(`const [path, setPath] = useState<Todo[]>([]); const at = path.at(-1) ?? first; return <ul>{at?.author?.todos.map((row) => <li onClick={() => setPath([...path, row])}>{row.text}</li>)}</ul>;`),
    'two states': page(`const [todo, setTodo] = useState<Maybe>(first); const [next, setNext] = useState<Maybe>(null); return <b onClick={() => { setNext(todo?.author?.todos[0]); setTodo(next); }}>{todo?.text}</b>;`),
    'a ref': page(`const todo = useRef<Maybe>(first); return <b onClick={() => { todo.current = todo.current?.author?.todos[0]; }}>{todo.current?.text}</b>;`),
    'a reducer': page(`const [todo, down] = useReducer((was: Maybe, action: 'down') => was?.author?.todos[0], first); return <b onClick={() => down('down')}>{todo?.text}</b>;`),
    'a member of a reducer': page(`const [state, down] = useReducer((was: { todo: Maybe; steps: number }, action: 'down') => ({ ...was, todo: was.todo?.author?.todos[0] }), { todo: first, steps: 0 }); return <b onClick={() => down('down')}>{state.todo?.text}</b>;`),
    'a path in a reducer': page(`const [state, open] = useReducer((was: { path: Todo[] }, row: Todo) => ({ path: [...was.path, row] }), { path: [] }); const at = state.path.at(-1) ?? first; return <ul>{at?.author?.todos.map((row) => <li onClick={() => open(row)}>{row.text}</li>)}</ul>;`),
  }))('refuses %s that goes one level further down each time', async (_, program) => {
    const { errors } = await compile(program);
    expect(errors).toEqual([expect.stringMatching(/goes one level further down the data each time/)]);
  }, compileLimit(1));

  it.each(Object.entries({
    'a loop that swaps two': `export function page() { let a = startQuery().todo({ id: 'x' }), b = startQuery().todo({ id: 'y' }); for (let i = 0; i < 3; i++) { const kept = a; a = b; b = kept; } return a?.text; }`,
    'a list a loop makes shorter': `export function page() { let rows: readonly Todo[] = ${TODOS}; for (const id of ['a', 'b']) rows = rows.filter((row) => row.id !== id); while (rows.length > 3) rows = rows.slice(1); return rows.map((row) => row.text); }`,
    'the best of a list': `export function page() { return ${TODOS}.reduce((best: Todo | null, todo) => { if (!best) return todo; if (best.done) return best; return todo; }, null)?.text; }`,
    'levels written out, read in a closure': `export function page() { let todo = startQuery().todo({ id: 'x' }); todo = todo?.author?.todos[0] ?? null; todo = todo?.author?.todos[0] ?? null; const read = () => todo?.text; return read(); }`,
    'the last of a loop, declared null as its type': `export function page() { let last = null as Todo | null; for (const todo of ${TODOS}) last = todo; return last?.text; }`,
    'the last of a forEach, declared undefined as its type': `export function page() { let last = undefined as Todo | undefined; ${TODOS}.forEach((todo) => { last = todo; }); return last?.text; }`,
    'a list built in a loop, declared [] as its type': `export function page() { let rows = [] as Todo[]; for (const todo of ${TODOS}) rows = [...rows, todo]; return rows.map((row) => row.text); }`,
    'state that keeps the rows clicked': page(`const [open, setOpen] = useState<Todo[]>([]); return <ul>{first?.author?.todos.map((row) => <li onClick={() => setOpen([...open.filter((each) => each.id !== row.id), row])}>{open.map((each) => each.text)}</li>)}</ul>;`),
    'state set back from another': page(`const [todo, setTodo] = useState<Maybe>(first); const [last, setLast] = useState<Maybe>(null); return <b onClick={() => { setLast(todo); setTodo(last); }}>{todo?.text}</b>;`),
    'state found by what it holds': page(`const [todo, setTodo] = useState<Maybe>(first); return <b onClick={() => setTodo(first?.author?.todos.find((row) => row.author?.id !== todo?.author?.id))}>{todo?.text}</b>;`),
    'a reducer that adds rows': page(`const [state, pick] = useReducer((was: { picked: Todo[] }, row: Todo) => ({ picked: [...was.picked, row] }), { picked: [] }); return <ul>{first?.author?.todos.map((row) => <li onClick={() => pick(row)}>{state.picked.map((each) => each.text)}</li>)}</ul>;`),
  }))('follows %s', async (_, program) => {
    const { errors, document } = await compile(program);
    expect(errors).toEqual([]);
    expect(document).toMatch(/\btext\b/);
  }, compileLimit(1));
});
