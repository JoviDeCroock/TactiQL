import { startQuery, type Todo } from '../graphql';

// A Map copied with new Map(m) shares its lists with the original: what is pushed through one is read through the other.
// (Each function names its own maps: the compiler looks for fills by name.)
export function FillCopy() {
  const todos = startQuery().todos({ limit: 3 });
  const groups = new Map<string, Todo[]>([['all', []]]);
  const copy = new Map(groups);
  for (const todo of todos) copy.get('all')!.push(todo);
  return groups.get('all')!.map((todo) => todo.text);
}
export function FillOriginal() {
  const todos = startQuery().todos({ limit: 3 });
  const original = new Map<string, Todo[]>([['all', []]]);
  const copied = new Map(original);
  for (const todo of todos) original.get('all')!.push(todo);
  return copied.get('all')!.map((todo) => todo.done);
}
export function SetOnCopy() {
  const todos = startQuery().todos({ limit: 3 });
  const empty = new Map<string, Todo[]>();
  const added = new Map(empty);
  added.set('all', [...todos]);
  return added.get('all')!.map((todo) => todo.id);
}
export function FillTemporary() {
  const todos = startQuery().todos({ limit: 3 });
  const kept = new Map<string, Todo[]>([['all', []]]);
  for (const todo of todos) new Map(kept).get('all')!.push(todo);
  return kept.get('all')!.map((todo) => todo.text);
}
export function FillLet() {
  const todos = startQuery().todos({ limit: 3 });
  const lists = new Map<string, Todo[]>([['all', []]]);
  let other = new Map(lists);
  for (const todo of todos) other.get('all')!.push(todo);
  other = new Map();
  return [lists.get('all')!.map((todo) => todo.text), other.size];
}
// A list set on the copy (`copy.set(key, list)`) is the copy's alone: what the original's lists are read for is not
// selected on it. (What the copy is read for is selected on the original's lists: the compiler does not tell a Map's
// keys apart, as for one Map read by two keys.)
export function SetOnCopyOnly() {
  const query = startQuery();
  const todos = query.todos({ limit: 3 });
  const viewerTodos = query.viewer!.todos;
  const base = new Map<string, Todo[]>([['all', []]]);
  const widened = new Map(base);
  widened.set('mine', [...viewerTodos]);
  for (const todo of todos) base.get('all')!.push(todo);
  return [base.get('all')!.map((todo) => todo.text), widened.get('mine')!.map((todo) => todo.id)];
}
