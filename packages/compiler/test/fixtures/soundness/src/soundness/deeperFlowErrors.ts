import { startQuery, type Todo } from '../graphql';

function fill(list: unknown[]) {
  list.push({ text: 'made up' });
}

function fillMap(map: Map<string, unknown>) {
  map.set('x', [{ text: 'made up' }]);
}

function fillRecord(record: Record<string, unknown>) {
  record.x = { text: 'made up' };
}

// The filled forms of deeperFlows.ts, each handed to a project function that may put other data into it.
export function BoxesHanded() {
  const q = startQuery();
  const rows: { todo: Todo }[] = [];
  q.todos.forEach((todo) => rows.push({ todo }));
  fill(rows);
  return rows.map((row) => row.todo.text);
}

export function MapOfListsHanded() {
  const q = startQuery();
  const m = new Map<string, Todo[]>();
  for (const todo of q.todos) m.set(todo.id, [...(m.get(todo.id) ?? []), todo]);
  fillMap(m);
  return [...m.values()].flat().map((todo) => todo.text);
}

export function FieldHanded() {
  const q = startQuery();
  const acc: { open: Todo[]; done: Todo[] } = { open: [], done: [] };
  for (const todo of q.todos) (todo.done ? acc.done : acc.open).push(todo);
  fill(acc.open);
  return acc.open.map((todo) => todo.text);
}

export function IndexHanded() {
  const q = startQuery();
  const list: Todo[] = [];
  q.todos.forEach((todo, i) => {
    list[i] = todo;
  });
  fill(list);
  return list.map((todo) => todo.text);
}

export function AliasHanded() {
  const q = startQuery();
  const list: Todo[] = [];
  const out = list;
  out.push(q.todos[0]!);
  fill(out);
  return list.map((todo) => todo.text);
}

export function RecordHanded() {
  const q = startQuery();
  const byId: Record<string, Todo> = {};
  for (const todo of q.todos) byId[todo.id] = todo;
  fillRecord(byId);
  return Object.values(byId).map((todo) => todo.text);
}

export function HandedBeforeFilled() {
  const q = startQuery();
  const list: Todo[] = [];
  fill(list);
  list.push(q.todos[0]!);
  return list.map((todo) => todo.text);
}
