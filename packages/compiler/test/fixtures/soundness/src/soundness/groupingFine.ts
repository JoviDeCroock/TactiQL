import { startQuery, type Todo } from '../graphql';

// groupingErrors.ts with the advice of each error taken: each compiles and runs.

function fill(list: Todo[], todo: Todo) {
  list.push(todo);
}

// "write the function there, m.forEach((list) => list.push(todo))"
export function CallbackWrittenThere() {
  const m = new Map<string, Todo[]>([['a', []]]);
  const extra = startQuery().todo({ id: '3' })!;
  m.forEach((list) => list.push(extra));
  return [...m.values()].flat().map((todo) => todo.text);
}

// "or call it with each list and what to put in, fill(list, todo)"
export function CallbackCallsFill() {
  const m = new Map<string, Todo[]>([['a', []]]);
  const extra = startQuery().todo({ id: '3' })!;
  m.forEach((list) => fill(list, extra));
  return [...m.values()].flat().map((todo) => todo.text);
}

function addOwn(rec: Record<string, Todo[]>, todo: Todo) {
  (rec.own ??= []).push(todo);
}

// "Give addOwn what it puts in (addOwn(rec, todo), putting in todo as it is)"
export function HelperGiven() {
  const q = startQuery();
  const rec: Record<string, Todo[]> = {};
  for (const todo of q.todos({ limit: 2 })) rec[todo.id] = [todo];
  addOwn(rec, q.todo({ id: '3' })!);
  return Object.values(rec).map((list) => list.map((todo) => todo.text));
}

// "Fill it where it is read (m.set(key, [...(m.get(key) ?? []), todo]))"
export function FilledWhereRead() {
  const q = startQuery();
  const m = new Map<string, Todo[]>();
  for (const todo of q.todos({ limit: 2 })) m.set(todo.id, [todo]);
  const todo = q.todo({ id: '3' })!;
  const key = '1';
  m.set(key, [...(m.get(key) ?? []), todo]);
  return [...m.values()].map((list) => list.map((todo) => todo.text));
}

function fillAll(m: Map<string, Todo[]>, todo: Todo) {
  for (const list of m.values()) list.push(todo);
}

// "or fill it in a function of this module given what it puts in (fill(m, todo))"
export function FilledInThisModule() {
  const q = startQuery();
  const m = new Map<string, Todo[]>();
  for (const todo of q.todos({ limit: 2 })) m.set(todo.id, [todo]);
  fillAll(m, q.todo({ id: '3' })!);
  return [...m.values()].map((list) => list.map((todo) => todo.text));
}
