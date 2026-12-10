import { startQuery, type Todo } from '../graphql';

// Lists taken out of a Map or record and then filled (AP-f 1): what goes into any list of
// the collection is read by whatever reads any list of it. Each pushes a todo of another
// field (`todo(id: "3")`) into lists grouped from `todos`, and reads the text of all.

export function ValuesForOf() {
  const q = startQuery();
  const groups = new Map<string, Todo[]>();
  for (const todo of q.todos({ limit: 2 })) groups.set(todo.id, [todo]);
  const extra = q.todo({ id: '3' })!;
  for (const list of groups.values()) list.push(extra);
  return [...groups.values()].map((list) => list.map((todo) => todo.text));
}

export function MapForEach() {
  const q = startQuery();
  const groups = new Map<string, Todo[]>();
  for (const todo of q.todos({ limit: 2 })) groups.set(todo.id, [todo]);
  const extra = q.todo({ id: '3' })!;
  groups.forEach((list) => list.push(extra));
  return [...groups.values()].map((list) => list.map((todo) => todo.text));
}

export function GetThenTest() {
  const q = startQuery();
  const groups = new Map<string, Todo[]>();
  for (const todo of q.todos({ limit: 2 })) groups.set(todo.id, [todo]);
  const list = groups.get('1');
  if (list) list.push(q.todo({ id: '3' })!);
  return [...groups.values()].map((list) => list.map((todo) => todo.text));
}

export function RecordValuesForEach() {
  const q = startQuery();
  const rec: Record<string, Todo[]> = {};
  for (const todo of q.todos({ limit: 2 })) rec[todo.id] = [todo];
  const extra = q.todo({ id: '3' })!;
  Object.values(rec).forEach((list) => list.push(extra));
  return Object.values(rec).map((list) => list.map((todo) => todo.text));
}

export function EntriesForOf() {
  const q = startQuery();
  const groups = new Map<string, Todo[]>();
  for (const todo of q.todos({ limit: 2 })) groups.set(todo.id, [todo]);
  const extra = q.todo({ id: '3' })!;
  for (const [key, list] of groups) if (key !== extra.id) list.push(extra);
  return [...groups.values()].map((list) => list.map((todo) => todo.text));
}

export function RecordEntriesForOf() {
  const q = startQuery();
  const rec: Record<string, Todo[]> = {};
  for (const todo of q.todos({ limit: 2 })) rec[todo.id] = [todo];
  const extra = q.todo({ id: '3' })!;
  for (const [, list] of Object.entries(rec)) list.push(extra);
  return Object.values(rec).map((list) => list.map((todo) => todo.text));
}

function addTo(groups: Map<string, Todo[]>, key: string, todo: Todo) {
  const list = groups.get(key);
  if (list) list.push(todo);
  else groups.set(key, [todo]);
}

export function FilledByHelper() {
  const q = startQuery();
  const groups = new Map<string, Todo[]>();
  for (const todo of q.todos({ limit: 2 })) addTo(groups, todo.id, todo);
  addTo(groups, '1', q.todo({ id: '3' })!);
  return [...groups.values()].map((list) => list.map((todo) => todo.text));
}

export function MapOfMaps() {
  const q = startQuery();
  const byDone = new Map<boolean, Map<string, Todo[]>>();
  for (const todo of q.todos({ limit: 3 })) {
    let inner = byDone.get(todo.done);
    if (!inner) byDone.set(todo.done, (inner = new Map()));
    inner.set(todo.id, [...(inner.get(todo.id) ?? []), todo]);
  }
  const extra = q.todo({ id: '3' })!;
  for (const inner of byDone.values()) inner.get('1')?.push(extra);
  return [...byDone.values()].map((inner) => [...inner.values()].flat().map((todo) => todo.text));
}

export function MapOfMapsByGet() {
  const q = startQuery();
  const byDone = new Map<boolean, Map<string, Todo[]>>([[false, new Map([['1', []]])]]);
  byDone.get(false)!.get('1')!.push(q.todo({ id: '3' })!);
  return [...byDone.values()].map((inner) => [...inner.values()].flat().map((todo) => todo.text));
}
