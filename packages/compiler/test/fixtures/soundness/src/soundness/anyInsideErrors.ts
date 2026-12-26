import { useState } from 'react';
import { startQuery } from '../graphql';

type Loose = any;
const identity = <T,>(value: T): T => value;
function texts(todos: readonly any[]) {
  return todos.map((todo) => String(todo.text));
}
function isList(value: unknown): value is any[] {
  return Array.isArray(value);
}
function isAnything(value: unknown): value is any {
  return value !== null;
}
function assertList(value: unknown): asserts value is any[] {
  if (!Array.isArray(value)) throw new Error('not a list');
}

// Schema data given a type with any at or below its place: what is read after that is untyped, so TACTIQL1160 at the place.
export function CastList() {
  const todos = startQuery().todos({ limit: 2 }) as any[];
  return todos.map((todo) => String(todo.text));
}
export function CastArrayOf() {
  const todos = startQuery().todos({ limit: 2 }) as Array<any>;
  return todos.map((todo) => String(todo.text));
}
export function CastReadonly() {
  const todos = startQuery().todos({ limit: 2 }) as readonly any[];
  return todos.map((todo) => String(todo.text));
}
export function CastReadonlyArray() {
  const todos = startQuery().todos({ limit: 2 }) as ReadonlyArray<any>;
  return todos.map((todo) => String(todo.text));
}
export function CastTuple() {
  const todos = startQuery().todos({ limit: 2 }) as [any];
  return todos.map((todo) => String(todo.text));
}
export function CastPartial() {
  const todos = startQuery().todos({ limit: 2 }) as Partial<any>;
  return [String(todos[0].text)];
}
export function AngleList() {
  const todos = <any[]>startQuery().todos({ limit: 2 });
  return todos.map((todo) => String(todo.text));
}
export function Annotated() {
  const todos: readonly any[] = startQuery().todos({ limit: 2 });
  return todos.map((todo) => String(todo.text));
}
export function Destructured() {
  const [first]: readonly any[] = startQuery().todos({ limit: 2 });
  return [String(first.text)];
}
export function Parameter() {
  return texts(startQuery().todos({ limit: 2 }));
}
export function Returned() {
  const todos = startQuery().todos({ limit: 2 });
  const all = (): readonly any[] => todos;
  return all().map((todo) => String(todo.text));
}
export function ReturnedAny() {
  const todo = startQuery().todos({ limit: 2 })[0];
  const one = (): any => todo;
  return [String(one().text)];
}
export function StateOf() {
  const [todos] = useState<readonly any[]>(startQuery().todos({ limit: 2 }));
  return todos.map((todo) => String(todo.text));
}
export function TypeArgument() {
  const todos = identity<readonly any[]>(startQuery().todos({ limit: 2 }));
  return todos.map((todo) => String(todo.text));
}
export function PromiseOf() {
  const todos: Promise<any> = Promise.resolve(startQuery().todos({ limit: 2 }));
  return todos.then((all) => [String(all[0].text)]);
}
export function MapOf() {
  const byKey = new Map<string, any>([['all', startQuery().todos({ limit: 2 })]]);
  return [String(byKey.get('all')[0].text)];
}
export function Alias() {
  const todos: Loose = startQuery().todos({ limit: 2 });
  return [String(todos[0].text)];
}
export function AliasCast() {
  const todos = startQuery().todos({ limit: 2 }) as Loose;
  return [String(todos[0].text)];
}
export function Member() {
  const todos: readonly { author: any }[] = startQuery().todos({ limit: 2 });
  return todos.map((todo) => String(todo.author?.name));
}
export function Predicate() {
  const todos: unknown = startQuery().todos({ limit: 2 });
  return isList(todos) ? todos.map((todo) => String(todo.text)) : [];
}
export function PredicateObject() {
  const todo: unknown = startQuery().todos({ limit: 2 })[0];
  return isAnything(todo) ? [String(todo.text)] : [];
}
export function Asserted() {
  const todos: unknown = startQuery().todos({ limit: 2 });
  assertList(todos);
  return todos.map((todo) => String(todo.text));
}
export function IsArray() {
  const todos = startQuery().todos({ limit: 2 });
  return Array.isArray(todos) ? todos.map((todo) => String(todo.text)) : [];
}
export function IsArrayUnknown() {
  const todos: unknown = startQuery().todos({ limit: 2 });
  return Array.isArray(todos) ? todos.map((todo) => String(todo.text)) : [];
}

// Any at or below a member of an object type the data is put in: the member it sits under says any.
type Tree = { children: Tree[]; value: any };
export function BoxItems() {
  const box: { items: readonly any[] } = { items: startQuery().todos({ limit: 2 }) };
  return box.items.map((todo) => String(todo.text));
}
export function BoxArgument() {
  const box = identity<{ items: readonly any[] }>({ items: startQuery().todos({ limit: 2 }) });
  return box.items.map((todo) => String(todo.text));
}
export function NestedArgument() {
  const nested = identity<{ a: { b: any } }>({ a: { b: startQuery().todos({ limit: 2 }) } });
  return nested.a.b.map((todo: { text: string }) => todo.text);
}
export function TreeArgument() {
  const tree = identity<Tree>({ children: [], value: startQuery().todos({ limit: 2 }) });
  return tree.value.map((todo: { text: string }) => todo.text);
}
// Read by name through an index signature: TACTIQL1013 alone, not TACTIQL1160 too.
export function IndexArgument() {
  const [first] = startQuery().todos({ limit: 2 });
  const record = identity<{ [key: string]: any }>(first!);
  return [String(record.text)];
}

// The answer of a predicate given to an assertion narrows what the predicate was asked of.
function assertThat(value: unknown): asserts value {
  if (!value) throw new Error('not so');
}
export function AssertedAnswer() {
  const todos: unknown = startQuery().todos({ limit: 2 });
  assertThat(Array.isArray(todos));
  return todos.map((todo) => String(todo.text));
}
