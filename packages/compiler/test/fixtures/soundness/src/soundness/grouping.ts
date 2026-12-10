import { startQuery, type Todo } from '../graphql';

// Grouping idioms (review F8): a Map or record of lists filled in a loop and read back. Each
// runs against the server with the guard on.

export function MapSpreadForOf() {
  const m = new Map<string, Todo[]>();
  for (const todo of startQuery().todos({ limit: 3 })) {
    const key = todo.author?.id ?? '';
    m.set(key, [...(m.get(key) ?? []), todo]);
  }
  const out: string[] = [];
  for (const [, list] of m) for (const todo of list) out.push(todo.text);
  return out;
}

export function MapSpreadKeyTwice() {
  const m = new Map<string, Todo[]>();
  for (const todo of startQuery().todos({ limit: 3 })) m.set(String(todo.done), [...(m.get(String(todo.done)) ?? []), todo]);
  return [...m.values()].flat().map((todo) => todo.text);
}

export function MapSpreadGet(id: string) {
  const m = new Map<string, Todo[]>();
  for (const todo of startQuery().todos({ limit: 3 })) {
    const key = todo.author?.id ?? '';
    m.set(key, [...(m.get(key) ?? []), todo]);
  }
  return (m.get(id) ?? []).map((todo) => todo.done);
}

export function MapSpreadArrayFrom() {
  const m = new Map<string, Todo[]>();
  for (const todo of startQuery().todos({ limit: 3 })) {
    const key = todo.author?.id ?? '';
    m.set(key, [...(m.get(key) ?? []), todo]);
  }
  return Array.from(m, ([key, list]) => [key, list.map((todo) => todo.id)]);
}

export function RecordNullishAssign() {
  const rec: Record<string, Todo[]> = {};
  for (const todo of startQuery().todos({ limit: 3 })) (rec[todo.author?.id ?? ''] ??= []).push(todo);
  const out: string[] = [];
  for (const key in rec) for (const todo of rec[key]!) out.push(todo.text);
  return out;
}

export function RecordNullishAssignValues() {
  const rec: Record<string, Todo[]> = {};
  for (const todo of startQuery().todos({ limit: 3 })) (rec[todo.author?.id ?? ''] ??= []).push(todo);
  return Object.entries(rec).map(([id, todos]) => [id, todos.map((todo) => todo.done)]);
}

export function RecordIfMissing() {
  const rec: Record<string, Todo[]> = {};
  for (const todo of startQuery().todos({ limit: 3 })) {
    const key = String(todo.done);
    if (!rec[key]) rec[key] = [];
    rec[key]!.push(todo);
  }
  return Object.keys(rec).map((key) => rec[key]!.map((todo) => todo.id));
}

export function RecordSpread() {
  const rec: Record<string, Todo[]> = {};
  for (const todo of startQuery().todos({ limit: 3 })) {
    const key = String(todo.done);
    rec[key] = [...(rec[key] ?? []), todo];
  }
  return Object.values(rec).map((list) => list.map((todo) => todo.text));
}

export function RecordGetOrAssign() {
  const rec: Record<string, Todo[]> = {};
  for (const todo of startQuery().todos({ limit: 3 })) {
    const key = todo.author?.id ?? '';
    const list = rec[key] ?? (rec[key] = []);
    list.push(todo);
  }
  return Object.values(rec).map((list) => list.map((todo) => todo.text));
}

export function MapGetOrSet() {
  const m = new Map<string, Todo[]>();
  for (const todo of startQuery().todos({ limit: 3 })) {
    let list = m.get(todo.author?.id ?? '');
    if (!list) m.set(todo.author?.id ?? '', (list = []));
    list.push(todo);
  }
  return [...m].map(([id, todos]) => [id, todos.map((todo) => todo.text)]);
}

export function MapHasThenGet() {
  const m = new Map<string, Todo[]>();
  for (const todo of startQuery().todos({ limit: 3 })) {
    const key = String(todo.done);
    if (!m.has(key)) m.set(key, []);
    m.get(key)!.push(todo);
  }
  return [...m.values()].map((list) => list.map((todo) => todo.text));
}

export function ReduceIntoRecord() {
  const byId = startQuery().todos({ limit: 3 }).reduce<Record<string, Todo>>((acc, todo) => {
    acc[todo.id] = todo;
    return acc;
  }, {});
  return byId['2']?.text;
}

function useSplit() {
  const lists = { open: [] as Todo[], done: [] as Todo[] };
  for (const todo of startQuery().todos({ limit: 3 })) (todo.done ? lists.done : lists.open).push(todo);
  return lists;
}

export function SplitByHook() {
  const { open, done } = useSplit();
  return [open.map((todo) => todo.text), done.map((todo) => todo.author?.name)];
}

function useSplitNamed() {
  const open: Todo[] = [];
  const done: Todo[] = [];
  const lists = { open, done };
  for (const todo of startQuery().todos({ limit: 3 })) (todo.done ? lists.done : lists.open).push(todo);
  return lists;
}

export function SplitByHookNamed() {
  const { open, done } = useSplitNamed();
  return [open.map((todo) => todo.text), done.map((todo) => todo.author?.name)];
}

function useSplitTyped() {
  const lists: { open: Todo[]; done: Todo[] } = { open: [], done: [] };
  for (const todo of startQuery().todos({ limit: 3 })) (todo.done ? lists.done : lists.open).push(todo);
  return lists;
}

export function SplitByHookTyped() {
  const { open, done } = useSplitTyped();
  return [open.map((todo) => todo.text), done.map((todo) => todo.author?.name)];
}
