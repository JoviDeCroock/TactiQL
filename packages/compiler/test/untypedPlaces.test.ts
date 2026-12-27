/**
 * Schema data put where its type says nothing of it: a state, a list, a Map or a Set typed `any`, one typed loosely whose
 * method gives back what it holds, a parameter typed `unknown` or with `any` in it, a list a condition narrows to `any[]`.
 * What is read of it there is fetched, or said where it goes in; a container nothing is read out of is left alone.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { todo: Todo! todos: [Todo!]! found: [Found!]! }
union Found = Todo | User
type Todo { id: ID! text: String! done: Boolean! user: User note(size: Int!): String! }
type User { id: ID! name: String! }
`;
const HEAD = `import { useReducer, useState } from 'react';
import { startQuery, type Todo } from './graphql';
declare const flag: boolean;
declare function log(value: unknown): void;
`;
const state = (value: string, read = 'picked?.text') => `
export function Page() {
  const { todo } = startQuery();
  const [picked, setPicked] = useState<any>(null);
  let last: Todo | undefined;
  return <button onClick={() => setPicked(${value})}>{${read}}{last ? 1 : 0}</button>;
}`;
const held = (container: string, puts: string, read: string) => `
${container}
export function Page() { const { todo, todos } = startQuery(); ${puts} return <p>{String(${read})}{todos.length}{todo.id}</p>; }`;
const given = (body: string) => `
function describe(x: unknown) { ${body} }
export function Page() { return <p>{String(describe(startQuery().found[0]))}</p>; }`;

const rows = (body: string, before = '') => `
${before}
export function Page() { const todos: readonly Todo[] = startQuery().todos; const { todo } = startQuery(); ${body} }`;
const mapped = (callback: string, before = '') =>
  rows(`return <p>{todos.map(${callback}).join()}{todo.id}</p>;`, before);

/** Said where the data goes in, at the callback's parameter, or where the condition narrows it to a list of any. */
const SAID: Record<string, string> = {
  stateCast: state('todo as Todo'),
  stateSatisfies: state('todo satisfies Todo'),
  stateMember: state('{ todo: todo as Todo }', 'picked?.todo.text'),
  stateComma: state('(log(1), todo)'),
  stateAssigned: state('(last = todo)'),
  stateUpdater: state('() => todo as Todo'),
  dispatched: `
export function Page() {
  const { todo } = startQuery();
  const [picked, dispatch] = useReducer((_: any, action: any) => action, null);
  return <button onClick={() => dispatch(todo as Todo)}>{picked?.text}</button>;
}`,
  list: held('const rows: any[] = [];', 'rows.push(todo);', 'rows.map((each) => each.text)'),
  listOfAll: held('const rows: any[] = [];', 'rows.push(...todos);', 'rows[0].text'),
  listOfObjects: held('const rows: any[] = [];', 'rows.unshift({ todo });', 'rows[0].todo.text'),
  set: held('const rows = new Set<any>();', 'rows.add(todo as Todo);', '[...rows].map((each) => each.text)'),
  map: held('const rows = new Map<string, any>();', "rows.set('a', todo);", "rows.get('a').text"),
  mapOfLists: held('const rows = new Map<string, any[]>();', "rows.set('a', [todo]);", "rows.get('a')![0].text"),
  keyOfMap: held('const rows = new Map<any, number>();', 'rows.set(todo, 1);', '[...rows.keys()][0].text'),
  parameterMember: mapped('(each: { user: any }) => each.user?.name'),
  parameterPattern: mapped('({ user }: { user: any }) => user?.name'),
  parameterAlias: mapped('(each: Row) => each.user?.name', 'type Row = { user: any };'),
  parameterRecord: mapped('(each: Record<string, any>) => each.text'),
  parameterRest: mapped('(...[each]: readonly any[]) => each.text'),
  parameterRestList: mapped('(...all: ReadonlyArray<any>) => all[0].text'),
  parameterRestTuple: mapped('(...all: [any, number]) => all[0].text'),
  parameterList: mapped('(_, index, all: readonly any[]) => all[index].text'),
  parameterOfFunction: held(
    'const show = (each: { user: any }) => each.user?.name;',
    '',
    'todos.map((each) => show(each))',
  ),
  parameterOfComponent: held(
    'const Show = ({ each }: { each: { user: any } }) => <b>{each.user?.name}</b>;',
    '',
    '<Show each={todo} />',
  ),
  narrowedByConst: rows(
    'const isList = Array.isArray(todos); return <p>{isList ? todos.map((each) => each.text) : todo.id}</p>;',
  ),
  narrowedByConsts: rows(
    'const isList = Array.isArray(todos); const known = !isList; if (known) return <p>{todo.id}</p>; return <p>{todos.map((each) => each.text)}</p>;',
  ),
  narrowedCompared: rows('return <p>{Array.isArray(todos) === true ? todos.map((each) => each.text) : todo.id}</p>;'),
  narrowedNotFalse: rows('return <p>{false !== Array.isArray(todos) ? todos.map((each) => each.text) : todo.id}</p>;'),
  narrowedByCase: rows(
    'switch (true) { case Array.isArray(todos): return <p>{todos.map((each) => each.text)}</p>; } return <p>{todo.id}</p>;',
  ),
  narrowedAsserted: rows(
    'ok(Array.isArray(todos)); return <p>{todos.map((each) => each.text)}{todo.id}</p>;',
    'declare function ok(value: unknown): asserts value;',
  ),
};
/** A built-in that reads every field, handed on, also by another name. */
const WHOLE: Record<string, string> = {
  byConst: mapped('keys', 'const keys = Object.keys;'),
  byPattern: mapped('names', 'const { keys: names } = Object;'),
  byObject: mapped('by.list', 'const by = { list: Object.values };'),
  ofGlobal: mapped('globalThis.Object.keys'),
  toGeneric: rows(
    'const { stringify } = JSON; return <p>{each(todos, stringify)}{todo.id}</p>;',
    'function each<T>(all: readonly T[], show: (item: T) => string) { return all.map((item) => show(item)); }',
  ),
};
/** Taken out of the container by a method, and read. */
const TAKEN: Record<string, string> = {
  spliced: held('const kept: object[] = [];', 'kept.push(todo);', '(kept.splice(0) as any[])[0].text'),
};
/** Typed `object` or `unknown`, and handed on by the method that puts in or takes out: the warning of any other read of it. */
const WARNED: Record<string, string> = {
  added: held('const kept = new Set<object>();', '', '([...kept.add(todo)] as any[])[0].text'),
  addedTwice: held('const kept = new Set<object>();', '', '([...kept.add(todo).add(todos[0]!)] as any[])[0].text'),
  filled: held('const kept: object[] = [];', 'const all = kept.fill(todo);', '(all as any[])[0].text'),
  setInMap: held(
    'const kept = new Map<string, unknown>();',
    "const all = todos.map((each) => kept.set('a', each));",
    "(all[0]!.get('a') as any).text",
  ),
};
/** Nothing is read out of the container, or what is put in it is no data. */
const QUIET: Record<string, string> = {
  asked: held('const seen = new Set<any>();', 'if (!seen.has(todo)) seen.add(todo);', 'seen.size'),
  counted: held('const rows: any[] = [];', 'rows.push(todo);', 'rows.length'),
  texts: held('const rows: any[] = [];', 'rows.push(todo.id);', 'rows.join()'),
  copies: held('const rows: any[] = [];', 'rows.push({ id: todo.id });', 'rows.map((each) => each.id).join()'),
  parameterScalar: mapped('(each: { id: any }, index: any) => each.id + index'),
  parameterPart: mapped('({ id }: { id: string; user: any }) => id'),
  answerShown: rows(
    'const isList = Array.isArray(todos); return <p>{String(isList)}{todos.map((each) => each.id)}{todo.id}</p>;',
  ),
  ownKeys: mapped('keys', 'const keys = (each: Todo) => each.id;'),
  weak: held('const seen = new WeakMap<any, string>();', "seen.set(todo, 'a');", 'seen.get(todo)'),
  dropped: held(
    'const kept: object[] = [];',
    'kept.push(todo); kept.splice(0); void kept.splice(0, 1);',
    'kept.length',
  ),
  byEach: held('const seen = new Set<object>();', 'todos.forEach((each) => seen.add(each));', 'seen.size'),
  behind: held('const seen = new Set<object>();', 'seen.has(todo) || seen.add(todo); flag ? 0 : seen.add(todo);', '1'),
  chained: held('const seen = new Set<object>();', 'seen.add(todo).add(todos[0]!);', 'seen.add(todo).size'),
  byHelper: held(
    'const seen = new Set<object>(); const put = (each: Todo) => seen.add(each);',
    'put(todo);',
    'seen.size',
  ),
};
/** A field only some of the types of the data have is selected on those. */
const SELECTED: Record<string, string> = {
  asked1: given("return typeof x === 'object' && x && 'text' in x ? x.text : '';"),
  cast: given('const y = x as { id: string; text: string }; return y.id + y.text;'),
  castTwice: given('return (x as { id: string }).id + (x as { text: string }).text;'),
  either: given('const y = x as { text?: string; name?: string }; return y.text ?? y.name;'),
};
const WITH_ARGUMENTS = given('const y = x as { id: string; note: string }; return y.id + y.note;');

describe.each<BackendName>(['typescript', 'tsrs'])('schema data in a place typed loosely on %s', (backend) => {
  let result: CheckResult;
  beforeAll(async () => {
    const all = { ...SAID, ...WHOLE, ...WARNED, ...TAKEN, ...QUIET, ...SELECTED, withArguments: WITH_ARGUMENTS };
    const modules = Object.fromEntries(Object.entries(all).map(([name, body]) => [`${name}.tsx`, HEAD + body]));
    result = await checkProject(SDL, modules, backend);
  }, compileLimit(8));
  const said = (name: string) =>
    result.diagnostics.filter((each) => each.file.endsWith(`/${name}.tsx`)).map((each) => each.code);
  const every = (cases: Record<string, string>, code: string) =>
    expect(Object.fromEntries(Object.keys(cases).map((name) => [name, [...new Set(said(name))]]))).toEqual(
      Object.fromEntries(Object.keys(cases).map((name) => [name, [code]])),
    );

  it('is an error where data goes into a place typed any, or with any in it', () => {
    every(SAID, 'TACTIQL1160');
  });

  it('is an error where a built-in reads every field of it, by whatever name', () => {
    every(WHOLE, 'TACTIQL1351');
  });

  it('is said where a method that puts in or takes out hands on what a loosely typed container holds', () => {
    every(WARNED, 'TACTIQL1096');
  });

  it('is an error where a method takes it out and a field of it is read', () => {
    every(TAKEN, 'TACTIQL1007');
  });

  it('is left alone where nothing reads it out of the container', () => {
    expect(Object.keys(QUIET).flatMap((name) => said(name).map((code) => `${name} ${code}`))).toEqual([]);
  });

  it('selects a field read of a value typed unknown on the types of the data that have it', () => {
    const document = (name: string) =>
      result.operations.find((each) => each.name.startsWith(`${name}_`))!.document.replace(/\s+/g, ' ');
    expect(Object.keys(SELECTED).flatMap(said)).toEqual([]);
    for (const name of Object.keys(SELECTED)) expect(document(name), name).toMatch(/on Todo \{[^}]*\btext\b/);
    expect(document('either')).toMatch(/on User \{[^}]*\bname\b/);
  });

  it('is an error where that field takes arguments', () => {
    expect(said('withArguments')).toEqual(['TACTIQL1016']);
  });
});
