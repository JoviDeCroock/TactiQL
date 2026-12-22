import { startQuery, type Todo } from '../graphql';

type Authored = { author?: { name: string } | null };

// Schema data put into a Map, Set or list typed so that it says nothing of what it holds (object, unknown), as a key or
// a value, and read back by a method, an iterator or an item callback, then read by a field's name through a type of the
// code's: the field was not fetched, and nothing was said. Each is TACTIQL1001 at the read.
const looseHeldRows = new Map<object, boolean>();
export function LooseHeldKeySet() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  looseHeldRows.set(todo, true);
  const first = looseHeldRows.keys().next().value as Authored | undefined;
  return <p>{todo.text}{first?.author?.name}</p>;
}
export function LooseHeldGet() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const byIndex = new Map<number, object>();
  byIndex.set(1, todo);
  return <p>{todo.text}{(byIndex.get(1) as Authored | undefined)?.author?.name}</p>;
}
export function LooseHeldKeysSpread() {
  const todos = startQuery().todos({ limit: 2 });
  const order = new Map<object, number>();
  todos.forEach((todo, index) => order.set(todo, index));
  return <p>{todos.map((todo) => todo.text).join()}{[...order.keys()].map((key) => (key as Authored).author?.name).join()}</p>;
}
export function LooseHeldForEachKey() {
  const todos = startQuery().todos({ limit: 2 });
  const order = new Map<object, number>();
  for (const todo of todos) order.set(todo, 1);
  const names: string[] = [];
  order.forEach((_, key) => names.push(String((key as Authored).author?.name)));
  return <p>{todos.map((todo) => todo.text).join()}{names.join()}</p>;
}
export function LooseHeldSetValues() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const seen = new Set<object>();
  seen.add(todo);
  const names: string[] = [];
  for (const each of seen.values()) names.push(String((each as Authored).author?.name));
  return <p>{todo.text}{names.join()}</p>;
}
export function LooseHeldListFind() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const kept: unknown[] = [];
  kept.push(todo);
  return <p>{todo.text}{(kept.find(Boolean) as Authored | undefined)?.author?.name}</p>;
}

// Fine: a WeakMap's keys cannot be listed; a Map only asked by key; one iterated whole is followed; one typed by the data.
const looseHeldSeen = new WeakMap<object, string>();
export function LooseHeldWeak() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  looseHeldSeen.set(todo, todo.text);
  return <p>{looseHeldSeen.get(todo)}</p>;
}
const looseHeldCache = new Map<object, string>();
export function LooseHeldCache() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const known = looseHeldCache.get(todo) ?? todo.text.toUpperCase();
  looseHeldCache.set(todo, known);
  return <p>{known}</p>;
}
export function LooseHeldIterated() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const byIndex = new Map<number, object>();
  byIndex.set(1, todo);
  const names: string[] = [];
  for (const [, each] of byIndex) names.push(String((each as Authored).author?.name));
  return <p>{todo.text}{names.join()}</p>;
}
export function LooseHeldTyped() {
  const todos = startQuery().todos({ limit: 2 });
  const order = new Map<Todo, number>();
  todos.forEach((todo, index) => order.set(todo, index));
  return <p>{[...order.keys()].map((key) => key.author?.name).join()}</p>;
}
