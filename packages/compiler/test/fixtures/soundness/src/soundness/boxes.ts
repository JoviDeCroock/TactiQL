import { startQuery, type Todo } from '../graphql';

// Built-ins that hand on the data they are given in another box: what is read of the
// box selects on the data in it. Each runs against the server with the guard on.


// `Object.entries`, `Object.values`, `Object.fromEntries` and `new Map(...)` of an object the code makes.
export function Entries() {
  const q = startQuery();
  return Object.entries({ item: q.todos[0]! })[0]![1].text;
}

export function EntriesCallback() {
  const q = startQuery();
  return Object.entries({ item: q.todos[0]! }).map(([, item]) => item.text);
}

export function EntriesRoundTrip() {
  const q = startQuery();
  return Object.fromEntries(Object.entries({ item: q.todos[0]! })).item.text;
}

export function MapFromEntries() {
  const q = startQuery();
  return new Map(Object.entries({ item: q.todos[0]! })).get('item')!.text;
}

export function Values() {
  const q = startQuery();
  return Object.values({ item: q.todos[0]! })[0]!.text;
}

// `structuredClone` of an object holding data, and a field with arguments read on the copy.
export function Clone() {
  const q = startQuery();
  return structuredClone({ item: q.todos[0]! }).item.text;
}

export function CloneArgument() {
  const q = startQuery();
  return structuredClone({ item: q.todos[0]! }).item.comments({ first: 2 })[0]?.body;
}

// A list field with optional arguments read as a plain property, in a `Set`.
export function ArrayFromSet() {
  const q = startQuery();
  return Array.from(new Set(q.todos))[0]!.text;
}

export function SetIteration() {
  const q = startQuery();
  const items = new Set(q.todos);
  for (const item of items) return item.text;
}

export function SetSpread() {
  const q = startQuery();
  return [...new Set(q.todos)][0]!.text;
}

export function SetValues() {
  const q = startQuery();
  return new Set(q.todos).values().next().value?.text;
}

// Callbacks that make boxes or lists of them.
export function ArrayFromMapping() {
  const q = startQuery();
  return Array.from(q.todos, (item) => ({ item }))[0]!.item.text;
}

export function GroupBy() {
  const q = startQuery();
  return Object.groupBy(q.todos, (item) => (item.done ? 'yes' : 'no')).yes![0]!.text;
}

export function MapGroupBy() {
  const q = startQuery();
  return Map.groupBy(q.todos, (item) => item.done).get(true)![0]!.text;
}

export function FlatMap() {
  const q = startQuery();
  return q.todos.flatMap((item) => [{ item }])[0]!.item.text;
}

export function ReduceArray() {
  const q = startQuery();
  return q.todos.reduce((items, item) => [...items, item], [] as Todo[])[0]!.text;
}

export function ReduceWrapper() {
  const q = startQuery();
  return q.todos.reduce((best, item) => (item.done ? { item } : best), { item: q.todos[0]! }).item.text;
}

// Lists and collections the code fills.
export function MapSet() {
  const q = startQuery();
  const data = new Map<string, NonNullable<typeof q.viewer>>();
  if (q.viewer) data.set('user', q.viewer);
  return data.get('user')?.name;
}

export function Filled() {
  const q = startQuery();
  const list: Todo[] = [];
  list.push(q.todos[0]!);
  list.unshift(q.todo({ id: '2' })!);
  list.splice(1, 0, ...q.todos.slice(2));
  const done = new Set<Todo>();
  q.todos.forEach((item) => item.done && done.add(item));
  return [list.map((item) => item.text), [...done].map((item) => item.author!.name)];
}
