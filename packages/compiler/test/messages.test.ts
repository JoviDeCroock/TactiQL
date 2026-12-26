/**
 * What diagnostics and reports say beside the rule itself: the advice names what the reader's own code and config hold
 * (keys, plurals, arguments, casts), and what it tells them to write compiles. One project, checked once: the words do
 * not depend on the checker backend.
 */
import { beforeAll, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { laterMount, schemaUsage, screenFixtureOf, type CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
scalar Day
type Query { todos: [Todo!]! repositories: [Repository!]! issues: [Issue!]! home: Country! person: Person! user: User! upload: Upload! tickets: [Ticket!]! }
type Todo { id: ID! text: String! done: Boolean! country: Country! person: Person! price: Money }
type Money { id: ID! amount: Int! }
type Person { id: ID! name: String! friends(filter: Filter, by: String): [String!]! }
input Filter { by: String names: [String!] state: State }
type Country { code: ID! name: String! }
type Repository { id: ID! name: String! }
type Issue { id: ID! title: String! }
type User { id: ID! todos: [Todo!]! }
type Upload { id: ID! todos: [Todo!]! }
type Ticket { id: ID! text: String! assignee: Assignee state: State! due: Day! }
enum State { OPEN CLOSED }
union Assignee = Person | Team
type Team { id: ID! label: String! }
type Mutation { addTodo(text: String!): Todo! clear: Boolean! setPrice(id: ID!): Todo! untag(id: ID!): Boolean! move(id: ID!, day: Day!): Todo! }
`;

const MODULES: Record<string, string> = {
  '../node_modules/track/index.d.ts': 'export function track(value: any): void;\n',
  '../node_modules/track/package.json': '{ "name": "track", "version": "1.0.0", "types": "index.d.ts" }',
  'State.tsx': `import { useState } from 'react';
import { startQuery, type Country, type Repository, type Issue } from './graphql';
declare function Picker(props: { onPick: (value: any) => void }): null;
export function Repositories() {
  const [picked, setPicked] = useState<Repository | null>(null);
  return <><p>{startQuery().repositories.length}{picked?.name}</p><Picker onPick={setPicked} /></>;
}
export function Countries() { const [country, setCountry] = useState<Country | null>(null);
  return <><p>{startQuery().home.name}{country?.name}</p><Picker onPick={setCountry} /></>; }

export function Issues() {
  const [issue, setIssue] = useState<Issue | null>(null);
  return <><p>{startQuery().issues.length}{issue?.title}</p><Picker onPick={setIssue} /></>;
}
`,
  'Track.tsx': `import { track } from 'track';
import { startQuery, type Todo } from './graphql';
export function Casts() { const t: unknown = startQuery().todos[0]!; track(t as Todo); return null; }
export function InObject() { const t = startQuery().todos[0]!; track({ a: t as Todo }); return null; }
`,
  'Lists.tsx': `import { startMutation, startQuery, temporaryId, type User, type Upload, type Todo } from './graphql';
export function OfUser() { const user = startQuery().user; const mutation = startMutation();
  return <button onClick={() => mutation.addTodo({ text: 'a' }, { insert: { into: user.todos, value: { id: temporaryId(), text: 'a' } } })}>{user.todos.map((todo) => todo.text)}</button>; }
export function OfUpload() { const upload = startQuery().upload; const mutation = startMutation();
  return <button onClick={() => mutation.addTodo({ text: 'a' }, { insert: { into: upload.todos, value: { id: temporaryId(), text: 'a' } } })}>{upload.todos.map((todo) => todo.text)}</button>; }
export function Clear() { const user = startQuery().user; const mutation = startMutation();
  return <button onClick={() => mutation.clear({ remove: user })}>x</button>; }
`,
  'Home.tsx': `import { startMutation, startQuery, temporaryId } from './graphql';
export function List({ who }: { who: string }) {
  return <ul>{startQuery().todos.map((todo) => <li key={todo.id}>{todo.text}{todo.country.name}{todo.person.friends({ filter: { by: who, names: [who, 'x'], state: 'OPEN' } }).length}</li>)}</ul>;
}
export function AddCountry() { const query = startQuery(); const it = query.home; const person = query.person; const mutation = startMutation();
  return <button onClick={() => mutation.addTodo({ text: 'n' }, { insert: { into: query.todos, value: { id: temporaryId(), text: 'n', country: it, person } } })}>{it.code}{person.id}</button>; }
`,
  'Promise.ts': `import { startMutation } from './graphql';
const THEN = 'then';
export function useAdd() {
  const mutation = startMutation();
  return (text: string) => {
    let pending: Promise<unknown> = mutation.addTodo({ text });
    if (text) pending = Promise.resolve(null);
    return pending[THEN]((x: unknown) => x);
  };
}
export function useMove() { const mutation = startMutation(); const move = mutation.move; return move; }
`,
  'Later.tsx': `import { startQuery, type Ticket } from './graphql';
function later<A extends unknown[]>(run: (...given: A) => void) { return (...given: A) => { setTimeout(() => run(...given)); }; }
const ofUnion = later((t: Ticket) => console.log(t.assignee?.__typename));
const ofPlain = later((t: Ticket) => console.log(t.state, t.due));
export function Later() { const ticket = startQuery().tickets[0]!;
  return <button onClick={() => { ofUnion(ticket); ofPlain(ticket); }}>x</button>; }
`,
  'Price.tsx': `import { startMutation } from './graphql';
export function Price() { const mutation = startMutation();
  return <button onClick={() => mutation.setPrice({ id: '1' }, { optimistic: { __typename: 'Todo', id: '1', price: { __typename: 'Money', id: 'm', amount: 1 } } })}>x</button>; }
`,
  'Api.ts': `import { connect, defineQuery, type Client } from './graphql';
declare const client: Client;
const api = connect(client);
const People = defineQuery((query) => query.person);
const run = api.fetch;
const load = api.fetch;
const own = api.fetch;
export { run };
export const handed = { load };
export const goRun = () => run(People);
export const goLoad = () => load(People);
export const goOwn = () => own(People);
`,
  'Untag.tsx': `import { startMutation, startQuery } from './graphql';
export function Untag({ mode }: { mode: "it's" }) { const query = startQuery(); const mutation = startMutation();
  return <button title={mode} onClick={() => mutation.untag({ id: '1' }, { remove: { from: query.todos, value: query.todos[0]! } })}>{query.todos.map((todo) => todo.text)}</button>; }
`,
  'Pushed.tsx': `import { startQuery, type Todo } from './graphql';
const renders: ((todo: Todo) => string)[] = [];
renders.push((todo) => todo.text);
export function Pushed() { const todo = startQuery().todos[0]!; return <p>{renders.map((render) => render(todo))}</p>; }
`,
  'lazyA.tsx': `import { lazy } from 'react';
import type { ComponentType } from 'react';
import type { Todo } from './graphql';
const path = './Home';
export const FromVariable = lazy(() => import(path) as Promise<{ default: ComponentType<{ todo: Todo }> }>);
`,
  'lazyB.tsx': `import { FromVariable } from './lazyA';
import { startQuery } from './graphql';
export function Lazy() { return <FromVariable todo={startQuery().todos[0]!} />; }
`,
};

let checked: CheckResult;
let removal: ReturnType<typeof laterMount>;
let usage: ReturnType<typeof schemaUsage>;
let screen: ReturnType<typeof screenFixtureOf>;
beforeAll(async () => {
  checked = await checkProject(
    SDL,
    MODULES,
    'typescript',
    (compiler, result) => {
      const untag = result.operations.find((operation) => operation.name === 'Untag_untagMutation')!;
      removal = laterMount(untag.entities, untag, []);
      usage = schemaUsage(compiler, ['Money']);
      screen = screenFixtureOf(compiler, 'Untag');
    },
    { keys: { User: null, Money: null, Upload: null, Country: ['code'] } },
  );
}, compileLimit(3));

/** The one diagnostic of a line of a module. */
const at = (place: string) => {
  const found = checked.diagnostics.filter((each) => `${each.file.split('/src/')[1]}:${each.line}` === place);
  expect(found.map((each) => each.code)).toHaveLength(1);
  return found[0]!;
};

it.each([
  ['a plural', 'State.tsx:6', 'repositories.find((repository) => repository.id === pickedId)'],
  [
    'the key the config gives a type',
    'State.tsx:9',
    "setCountry(country.code)) and look the country up in the query's current data: countries.find((country) => country.code === countryId)",
  ],
  ['an article before a vowel', 'State.tsx:13', '"issue" keeps an Issue across renders'],
  [
    'an article before a User',
    'Lists.tsx:3',
    'belongs to a User, and the config says User has no key (keys: { User: null })',
  ],
  ['an article before an Upload', 'Lists.tsx:5', 'belongs to an Upload, and'],
  ['the config that gives a type no key', 'Lists.tsx:7', 'The config says User has no key (keys: { User: null })'],
  ['a cast in parentheses', 'Track.tsx:3', '{ id: (t as Todo).id, <field>: (t as Todo).<field> }'],
  ['a cast in parentheses, in an object', 'Track.tsx:4', '{ id: (t as Todo).id, <field>: (t as Todo).<field> }'],
  ['the path a loader leaves unwritten', 'lazyB.tsx:3', 'the path it loads, "path", is not written out'],
  ['plain values, a custom scalar and an enum among them', 'Later.tsx:4', '(t: { state: string; due: unknown })'],
])('names %s', (_, place, text) => {
  expect(at(place).message).toContain(text);
});

it('names the key fields of a type in an object written out, and the variables of an argument as the code does', () => {
  const said = checked.diagnostics.filter((each) => each.file.endsWith('Home.tsx')).map((each) => each.message);
  expect(said.join('\n')).toContain('{ code: it.code, name: it.name }');
  expect(said.join('\n')).toContain('person.friends({ filter: { by: who, names: [who, "x"], state: \'OPEN\' } })');
});

it('gives no advice that would not compile or that is said already', () => {
  // A union has no plain value: `unknown` has no `__typename`.
  expect(at('Later.tsx:3').message).not.toContain('plain values');
  // The place the function is put in is the whole reason: no general sentence after it.
  expect(at('Pushed.tsx:3').message).toMatch(/renders = \[\(todo\) => todo\.text, \.\.\.\]\.$/);
  // Taken off as a constant key, `then` is `then`.
  expect(checked.diagnostics.filter((each) => each.file.endsWith('Promise.ts')).map((each) => each.line)).toEqual([11]);
  // Typed as the generated method takes them: `Day` is no type of the module.
  expect(at('Promise.ts:11').example!.after).toBe(
    'const move = (id: string, day: unknown) => mutation.move({ id, day });',
  );
});

it('offers to inline a method taken off connect() only where nothing else names it', () => {
  // `export { run }`, `{ load }`, and one that is only called.
  expect([5, 6, 7].map((line) => !!at(`Api.ts:${line}`).fix)).toEqual([false, false, true]);
});

it('counts what remove: { from: list } takes out among what a query mounted later asks for', () => {
  expect(removal?.types).toEqual(['Todo']);
});

it('calls no field a key of a type the config gives none', () => {
  expect(usage.fetched.map((each) => [each.field, each.key])).toEqual([
    ['amount', undefined],
    ['id', undefined],
  ]);
});

it('writes a prop whose type is a text with an apostrophe as a string that compiles', () => {
  expect(screen?.props).toEqual([{ name: 'mode', type: `"it's"`, value: String.raw`'it\'s'` }]);
});
