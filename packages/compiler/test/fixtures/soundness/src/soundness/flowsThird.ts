import { startQuery, type Todo } from '../graphql';

// A record of lists filled by key and read back by a key that is also a field name of the element.
export function ByDone() {
  const groups: Record<string, Todo[]> = {};
  for (const todo of startQuery().todos({ limit: 3 })) (groups[todo.done ? 'done' : 'open'] ??= []).push(todo);
  return [groups.done?.map((todo) => todo.text), groups['done']?.map((todo) => todo.id), groups.open?.map((todo) => todo.text)];
}
export function ByTags() {
  const groups: Record<string, Todo[]> = {};
  for (const todo of startQuery().todos({ limit: 3 })) (groups[todo.done ? 'tags' : 'open'] ??= []).push(todo);
  return groups.tags?.map((todo) => todo.text);
}
export function GroupedDone() {
  return Object.groupBy(startQuery().todos({ limit: 3 }), (todo) => (todo.done ? 'done' : 'open')).done?.map((todo) => todo.text);
}

// An object of lists declared with its keys and filled by a computed key.
export function Declared() {
  const groups: { a: Todo[]; b: Todo[] } = { a: [], b: [] };
  for (const todo of startQuery().todos({ limit: 3 })) groups[todo.done ? 'a' : 'b'].push(todo);
  return [groups.a.map((todo) => todo.text), groups.b.map((todo) => todo.text)];
}

// An object of two filtered lists handed to a callback.
export function Filtered() {
  const todos = startQuery().todos({ limit: 3 });
  return [{ closed: todos.filter((todo) => todo.done), open: todos.filter((todo) => !todo.done) }].map((group) => [
    group.closed.map((todo) => todo.text),
    group.open.map((todo) => todo.text),
  ]);
}

// Pairs made by a generic helper from two lists.
const zip = <A, B>(a: readonly A[], b: readonly B[]): [A, B][] => a.map((item, index) => [item, b[index]!]);
export function Zipped() {
  const todos = startQuery().todos({ limit: 3 });
  return zip(todos, todos.map((todo) => todo.author)).map(([todo, author]) => [todo.text, author?.name]);
}

// A value picked by a switch in a function called at once.
export function Picked(first: boolean) {
  const todos = startQuery().todos({ limit: 3 });
  const todo = (() => {
    switch (first) {
      case true: return todos[0];
      default: return todos[1];
    }
  })();
  return todo?.text;
}

// Pairs made by other generic helpers, and a tuple a function makes of what it is given.
const zipFrom = <A, B>(a: readonly A[], b: readonly B[]): [A, B][] => Array.from({ length: a.length }, (_, i) => [a[i]!, b[i]!]);
export function ZippedFrom() {
  const todos = startQuery().todos({ limit: 3 });
  return zipFrom(todos, todos.map((todo) => todo.author)).map(([todo, author]) => [todo.text, author!.name]);
}
const swap = <A, B>([a, b]: readonly [A, B]): [B, A] => [b, a];
export function Swapped() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const [author, again] = swap([todo, todo.author] as const);
  return [author!.name, again.text];
}

// Functions called where they are written, with a parameter that is not data, and async.
export function PickedBy(first: boolean) {
  const todos = startQuery().todos({ limit: 3 });
  const todo = ((pick: boolean) => (pick ? todos[0] : todos[1]))(first);
  return todo?.text;
}
export async function PickedLater() {
  const todos = startQuery().todos({ limit: 3 });
  const todo = await (async () => todos[2])();
  return todo?.text;
}
