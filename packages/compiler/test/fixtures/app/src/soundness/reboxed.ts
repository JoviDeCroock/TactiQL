import { startQuery } from '../graphql';

// Built-ins that put the same objects in another box: reads on the elements select on the source.

export function GroupBy() {
  const todos = startQuery().todos({});
  return Object.groupBy(todos, (todo) => (todo.done ? 'DONE' : 'OPEN')).OPEN?.map((todo) => todo.text);
}

export function MapGroupBy() {
  const todos = startQuery().todos({});
  return Map.groupBy(todos, (todo) => todo.done).get(true)?.map((todo) => todo.text);
}

export function ArrayFrom() {
  const todos = startQuery().todos({});
  return Array.from(new Set(todos)).map((todo) => todo.text);
}

export function ById(id: string) {
  const todos = startQuery().todos({});
  return new Map(todos.map((todo) => [todo.id, todo])).get(id)?.text;
}

export function SetIteration() {
  const todos = startQuery().todos({});
  const out: string[] = [];
  for (const todo of new Set(todos)) out.push(todo.text);
  return out;
}

export function Entries() {
  const todos = startQuery().todos({});
  const byId = Object.fromEntries(todos.map((todo) => [todo.id, todo]));
  return [byId['1']?.text, Object.entries(byId).map(([, todo]) => todo.done), Object.values(byId).map((todo) => todo.author?.id)];
}

// A copy: what is read on the copy is selected on the source.
export function Cloned() {
  const todos = startQuery().todos({});
  return structuredClone(todos).map((todo) => todo.text);
}

export function GroupedFromEntries() {
  const todos = startQuery().todos({});
  const groups = Object.groupBy(todos, (todo) => (todo.done ? 'DONE' : 'OPEN'));
  return Object.entries(groups).map(([status, group]) => [status, group?.map((todo) => todo.author?.name)]);
}
