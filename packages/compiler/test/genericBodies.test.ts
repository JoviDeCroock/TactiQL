/**
 * What the body of a generic function of the app does with data it is given as its type parameter: the fields it reads by
 * a key it is given, or by the names its constraint has, are selected through a `let`, a method that takes an item out of
 * a list, what a callback is given, a pattern, and what a function it is given returns. A use the compiler does not
 * follow, in a function that takes a key, is an error at the call, and never a field that is missing without a word.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { todo: Todo! todos: [Todo!]! }
type Todo { id: ID! text: String! done: Boolean! }
`;
const HEAD = `import { startQuery } from './graphql';
declare const flag: boolean;
`;
/** A function given the todos and the key `text`. */
const LISTS: Record<string, string> = {
  let: 'let x = items[0]!; return x[key];',
  assigned: 'let x: T; x = items[0]!; return x[key];',
  assignedInLoop: 'let i = 0; let x: T | undefined; while ((x = items[i++])) return x[key];',
  assignedByLoop: 'let x: T; for (x of items) return x[key];',
  assignedIfMissing: 'let x: T | undefined; x ??= items[0]!; return x[key];',
  copyInLet: 'let all = [...items]; all = all.slice(1); return all[0]![key];',
  filledInLet: 'let out: T[] = []; for (const x of items) out = out.toSpliced(0, 0, x); return out[0]![key];',
  pattern: 'let a: T; [a] = items as [T]; return a[key];',
  swapped: 'const all = [...items]; [all[0], all[1]] = [all[1]!, all[0]!]; return all[0]![key];',
  defaultInPattern: 'const [a = items[1]!] = items; return a[key];',
  pop: 'return [...items].pop()![key];',
  shift: 'return [...items].shift()![key];',
  splice: 'return [...items].splice(0, 1)[0]![key];',
  toSpliced: 'return items.toSpliced(0, 1)[0]![key];',
  with: 'return items.with(0, items[1]!)[0]![key];',
  fill: 'return [...items].fill(items[0]!)[0]![key];',
  splicedIn: 'const out: T[] = []; for (const x of items) out.splice(0, 0, x); return out[0]![key];',
  pushedAll: 'const out: T[] = []; out.push(...items); return out[0]![key];',
  listOfCallback: 'return items.map((_, i, all) => all[i]![key]);',
  listInRest: 'return items.map((...given) => given[2][0]![key]);',
  listOfReduce: "return items.reduce((out, _, i, all) => out + String(all[i]![key]), '');",
  reduceFromItem: 'return items.reduce((_, b) => b, items[0]!)[key];',
  entry: 'for (const entry of items.entries()) return entry[1][key];',
  entries: 'return [...items.entries()].map(([, x]) => x[key]);',
  arrayFrom: 'return Array.from(items, (x) => x[key]);',
  grouped: "return Map.groupBy(items, () => 'a').get('a')![0]![key];",
  keyOfMap:
    'const s: unknown[] = []; const m = new Map<T, number>(); for (const x of items) m.set(x, 1); m.forEach((n, x) => { s.push(n, x[key]); }); return s;',
  mapOfCallback:
    'const s: unknown[] = []; const m = new Map<number, T>(); items.forEach((x, i) => m.set(i, x)); m.forEach((_, i, all) => { s.push(all.get(i)![key]); }); return s;',
  secondOfSet: 'const s: unknown[] = []; new Set(items).forEach((_, x) => { s.push(x[key]); }); return s;',
  sortedContainer:
    "const m = new Map<string, T>(); for (const x of items) m.set('a', x); return [...m.values()].sort((a, b) => (a[key] > b[key] ? 1 : -1)).length;",
  reducedContainer:
    "const m = new Map<string, T>(); for (const x of items) m.set('a', x); return [...m.values()].reduce((out, x) => out + String(x[key]), '');",
};
/** A function given one that makes the data. */
const MADE: Record<string, readonly [parameters: string, body: string, call: string]> = {
  orFalse: ['make: () => T | false', "const made = make(); return made ? made.text : '';", 'f(() => flag && todo)'],
  orName: [
    "make: () => T | 'none', key: K",
    "const made = make(); return made === 'none' ? '' : made[key];",
    "f(() => (flag ? todo : 'none'), 'text')",
  ],
  orObject: [
    'make: () => T | { error: string }, key: K',
    "const made = make(); return 'error' in made ? '' : (made as T)[key];",
    "f(() => (flag ? { error: 'a' } : todo), 'text')",
  ],
  listOrFalse: [
    'make: () => readonly T[] | false, key: K',
    "const made = make(); return made ? made.map((x) => x[key]) : '';",
    "f(() => flag && todos, 'text')",
  ],
  listOfEither: [
    'make: () => readonly (T | false)[], key: K',
    'return make().map((x) => x && x[key]);',
    "f(() => [flag && todo], 'text')",
  ],
  promiseOrNot: [
    'make: () => T | Promise<T>, key: K',
    'const read = async () => { const made = await make(); console.log(made[key]); }; return read();',
    "f(() => todo, 'text')",
  ],
  promiseOfEither: [
    'make: () => Promise<T | false>',
    "const read = async () => { const made = await make(); console.log(made ? made.text : ''); }; return read();",
    'f(async () => flag && todo)',
  ],
  member: [
    'source: { make: () => T | false }',
    "const made = source.make(); return made ? made.text : '';",
    'f({ make: () => flag && todo })',
  ],
  record: [
    'byId: Record<string, T | false>, key: K',
    "const x = byId.a; return x ? x[key] : '';",
    "f({ a: flag && todo }, 'text')",
  ],
  // Not followed, and the constraint names every field the body can read.
  inGenerator: [
    'make: () => T',
    'const made = make(); function* each() { yield made; } for (const x of each()) return x.text;',
    'f(() => todo)',
  ],
};
const SAID: Record<string, readonly [string, string]> = {
  iterator: ['items: readonly T[], key: K', 'return items[Symbol.iterator]().next().value![key];'],
  generator: [
    'items: readonly T[], key: K',
    'function* each() { yield items[0]!; } for (const x of each()) return x[key];',
  ],
};
/** Nothing new is said of a use that reads no field, or that hands the data back. */
const CLEAN: Record<string, readonly [parameters: string, body: string, read: string]> = {
  logged: [
    'items: readonly T[], key: K',
    'console.log(items, String(items[0])); return items.map((x) => x[key]).length;',
    "f(todos, 'text')",
  ],
  memoized: [
    'make: () => T',
    'const held: { now?: T } = {}; const get = () => make(); held.now ??= get(); return held.now;',
    'f(() => todo).text',
  ],
};
/** A function typed any beside the data (`render: any`): what this call passes for it takes nothing, so nothing is read. */
const UNREAD: Record<string, readonly [parameters: string, body: string, call: string]> = {
  called: ['items: readonly T[], render: any', 'return items.map((x) => render(x));', 'f(todos, () => 1)'],
  mapped: ['items: readonly T[], render: any', 'return items.map(render);', 'f(todos, () => 1)'],
  leftOut: ['items: readonly T[], render?: any', 'return items.map((x) => render?.(x));', 'f(todos)'],
  memberOfProps: [
    'props: { items: readonly T[]; render: any }',
    'return props.items.map((x) => props.render(x));',
    'f({ items: todos, render: () => 1 })',
  ],
  taken: [
    '{ items, render = (x: any) => x.done }: { items: readonly T[]; render?: any }',
    'return items.map((x) => render(x));',
    'f({ items: todos, render: () => 1 })',
  ],
  indexOnly: [
    '{ items, render }: { items: readonly T[]; render: any }',
    'return <ul>{items.map((x, i) => <li>{render(i, x)}</li>)}</ul>;',
    '<F items={todos} render={(i: number) => i} />',
  ],
  element: [
    '{ items, render }: { items: readonly T[]; render: any }',
    'return <ul>{items.map((x) => <li>{render(x)}</li>)}</ul>;',
    '<F items={todos} render={() => 1} />',
  ],
};
/** The same, where the function may read of what it is given: an error at the call. */
const READ_ANY: Record<string, readonly [parameters: string, body: string, call: string]> = {
  takesIt: ['items: readonly T[], render: any', 'return items.map((x) => render(x));', 'f(todos, (x: any) => x.done)'],
  takesRest: [
    'items: readonly T[], render: any',
    'return items.map((x) => render(x));',
    'f(todos, (...x: any[]) => x[0].done)',
  ],
  byArguments: [
    'items: readonly T[], render: any',
    'return items.map((x) => render(x));',
    'f(todos, function () { return arguments[0].done; })',
  ],
  defaulted: [
    '{ items, render = (x: any) => x.done }: { items: readonly T[]; render?: any }',
    'return items.map((x) => render(x));',
    'f({ items: todos })',
  ],
  replaced: [
    'items: readonly T[], render: any',
    'render = (x: any) => x.done; return items.map((x) => render(x));',
    'f(todos, () => 1)',
  ],
  replacedInPattern: [
    'items: readonly T[], render: any',
    '[render] = [(x: any) => x.done]; return items.map((x) => render(x));',
    'f(todos, () => 1)',
  ],
  replacedInAlias: [
    'props: { items: readonly T[]; render: any }',
    'const p = props; p.render = (x: any) => x.done; return props.items.map((x) => props.render(x));',
    'f({ items: todos, render: () => 1 })',
  ],
  spreadOver: [
    '{ items, render }: { items: readonly T[]; render?: any }',
    'return <ul>{items.map((x) => <li>{render(x)}</li>)}</ul>;',
    '<F items={todos} render={() => 1} {...{ render: (x: any) => x.done }} />',
  ],
};
const rendered = (parameters: string, body: string, call: string) => `${HEAD}
function f<T>(${parameters}): any { ${body} }
const F = f;
export function Page() { const { todo, todos } = startQuery(); return <p>{String(${call})}{todo.id}{todos.length}</p>; }
`;
const page = (parameters: string, body: string, call: string) => `${HEAD}
function f<T extends { text: string }${/\bK\b/.test(parameters) ? ', K extends keyof T' : ''}>(${parameters}): unknown { ${body} }
export function Page() { const { todo, todos } = startQuery(); return [String(${call}), todo.id, todos.length]; }
`;

describe.each<BackendName>(['typescript', 'tsrs'])('the body of a generic function on %s', (backend) => {
  let result: CheckResult;
  beforeAll(async () => {
    const modules: Record<string, string> = {};
    for (const [name, body] of Object.entries(LISTS))
      modules[`${name}.ts`] = page('items: readonly T[], key: K', body, "f(todos, 'text')");
    for (const [name, given] of Object.entries(MADE)) modules[`${name}.ts`] = page(...given);
    for (const [name, [parameters, body]] of Object.entries(SAID))
      modules[`${name}.ts`] = page(parameters, body, "f(todos, 'text')");
    for (const [name, [parameters, body, read]] of Object.entries(CLEAN))
      modules[`${name}.ts`] = page(parameters, body, read).replace(
        '): unknown {',
        read.endsWith('.text') ? '): T {' : '): unknown {',
      );
    for (const forms of [UNREAD, READ_ANY]) {
      for (const [name, given] of Object.entries(forms)) modules[`${name}.tsx`] = rendered(...given);
    }
    result = await checkProject(SDL, modules, backend);
  }, compileLimit(10));
  const said = (name: string) =>
    result.diagnostics.filter((each) => new RegExp(`/${name}\\.tsx?$`).test(each.file)).map((each) => each.code);
  const asked = (name: string) =>
    result.operations.some((each) => each.name.startsWith(`${name}_`) && /\btext\b/.test(each.document));

  it('selects what it reads by a key of an item, however the item is taken out of the list', () => {
    expect(Object.keys(LISTS).filter((name) => said(name).length || !asked(name))).toEqual([]);
  });

  it('selects what it reads of what a function it is given returns, also beside values that are no data', () => {
    expect(Object.keys(MADE).filter((name) => said(name).length || !asked(name))).toEqual([]);
  });

  it('is an error at the call where it uses the data in a way the compiler does not follow', () => {
    expect(Object.keys(SAID).map((name) => [name, ...said(name)])).toEqual(
      Object.keys(SAID).map((name) => [name, 'TACTIQL1007']),
    );
  });

  it('says nothing of a use that reads no field, and follows data handed back', () => {
    expect(Object.keys(CLEAN).filter((name) => said(name).length || !asked(name))).toEqual([]);
  });

  it('says nothing of a function typed any that takes nothing of the data, and an error of one that may read it', () => {
    expect(Object.keys(UNREAD).filter((name) => said(name).length)).toEqual([]);
    expect(Object.keys(READ_ANY).filter((name) => !said(name).length)).toEqual([]);
  });
});
