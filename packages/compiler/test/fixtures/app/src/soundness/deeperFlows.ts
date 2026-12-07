import { startQuery, type Todo, type User } from '../graphql';

// One step deeper than the built-ins and filled containers of boxes.ts (review L4): each
// runs against the server with the guard on.

// Nested values through built-ins that box data again.
export function EntriesNested() {
  const q = startQuery();
  const rows = Object.entries({ a: { inner: { todo: q.todos[0]! } } });
  return rows.map(([key, value]) => key + value.inner.todo.text);
}

export function ValuesNested() {
  const q = startQuery();
  const m = { u: { v: q.todos[0]! } };
  return Object.values(Object.values(m)[0]!).map((todo) => todo.text);
}

export function FromEntriesNested() {
  const q = startQuery();
  const o = Object.fromEntries([['a', { deep: [q.todos[0]!] }]]);
  return o.a!.deep[0]!.text;
}

export function CloneNested() {
  const q = startQuery();
  return structuredClone({ a: { list: q.todos } }).a.list[0]!.text;
}

function wrap(todo: Todo) {
  return { todo, extra: 1 };
}

export function CloneOfHelper() {
  const q = startQuery();
  const c = structuredClone(wrap(q.todos[0]!));
  const { todo: { author, ...rest } } = c;
  return [author?.name, rest.text];
}

// Containers whose values are objects around the data.
export function MapOfBoxes() {
  const q = startQuery();
  const m = new Map(q.todos.map((todo) => [todo.id, { todo }] as const));
  const out: string[] = [];
  m.forEach((value) => out.push(value.todo.text));
  for (const [, { todo }] of m) out.push(String(todo.done));
  for (const value of m.values()) out.push(value.todo.id);
  return [out, Array.from(m.entries(), ([, value]) => value.todo.author?.name)];
}

export function GroupByBoxes() {
  const q = startQuery();
  const g = Map.groupBy(q.todos.map((todo) => ({ todo, n: 1 })), (box) => box.todo.done);
  return [...g].map(([done, items]) => [done, items.map(({ todo }) => todo.text)]);
}

// Generic helpers that pass data through a followed built-in.
function index<T extends { id: string }>(items: readonly T[]) {
  return Object.fromEntries(items.map((item) => [item.id, item] as const));
}

export function IndexHelper() {
  const q = startQuery();
  const byId = index(q.todos);
  return byId['1']?.text;
}

function uniq<T>(items: readonly T[]) {
  return new Set(items);
}

export function UniqHelper() {
  const q = startQuery();
  const s = uniq(q.todos.map((todo) => todo.author!));
  return [...s].map((user) => user.name);
}

function group<T>(items: readonly T[], key: (item: T) => boolean) {
  return Map.groupBy(items, key);
}

export function GroupHelper() {
  const q = startQuery();
  const g = group(q.todos, (todo) => todo.done);
  return g.get(true)?.map((todo) => todo.text);
}

// Concatenation into a list.
export function ReduceConcat() {
  const q = startQuery();
  const authors = q.todos.reduce<User[]>((list, todo) => list.concat(todo.author!), []);
  return authors.map((user) => user.name);
}

export function ConcatAssigned() {
  const q = startQuery();
  let list: Todo[] = [];
  list = list.concat(q.todos);
  list = [...list, q.todo({ id: '2' })!];
  return list.map((todo) => todo.text);
}

// Filled containers.
export function FilledBoxes() {
  const q = startQuery();
  const rows: { todo: Todo }[] = [];
  q.todos.forEach((todo) => rows.push({ todo }));
  return rows.map((row) => row.todo.text);
}

export function FilledMapOfLists() {
  const q = startQuery();
  const m = new Map<string, Todo[]>();
  for (const todo of q.todos) {
    const list = m.get(String(todo.done)) ?? [];
    list.push(todo);
    m.set(String(todo.done), list);
  }
  return [...m.values()].flat().map((todo) => todo.text);
}

export function FilledRest() {
  const q = startQuery();
  const list: Todo[] = [];
  list.push(...q.todos);
  const [first, ...rest] = list;
  return [first?.text, rest.map((todo) => todo.done)];
}

export function FilledFields() {
  const q = startQuery();
  const acc: { open: Todo[]; done: Todo[] } = { open: [], done: [] };
  for (const todo of q.todos) (todo.done ? acc.done : acc.open).push(todo);
  return acc.open.map((todo) => todo.text);
}

function useSplit() {
  const q = startQuery();
  const open: Todo[] = [];
  const done: Todo[] = [];
  for (const todo of q.todos) (todo.done ? done : open).push(todo);
  return { open, done, count: open.length };
}

export function FilledByHook() {
  const data = useSplit();
  return [data.open.map((todo) => todo.text), data.done[0]?.id, data.count];
}

export function FilledByIndex() {
  const q = startQuery();
  const list: Todo[] = [];
  q.todos.forEach((todo, i) => {
    list[i] = todo;
  });
  return list.map((todo) => todo.text);
}

export function FilledAlias() {
  const q = startQuery();
  const list: Todo[] = [];
  const out = list;
  out.push(q.todos[0]!);
  return list.map((todo) => todo.text);
}

export function KeyedBySchemaData() {
  const q = startQuery();
  const byAuthor = new Map<User, Todo[]>();
  for (const todo of q.todos) byAuthor.set(todo.author!, [todo]);
  return [...byAuthor].map(([user, todos]) => user.name + todos.map((todo) => todo.text).join());
}

export function FilledRecord() {
  const q = startQuery();
  const byId: Record<string, Todo> = {};
  for (const todo of q.todos) byId[todo.id] = todo;
  return [Object.values(byId).map((todo) => todo.text), byId['2']?.done];
}

export function FilledWeakMap() {
  const q = startQuery();
  const authors = new WeakMap<Todo, User>();
  const todo = q.todos[0]!;
  authors.set(todo, todo.author!);
  return authors.get(todo)?.name;
}
