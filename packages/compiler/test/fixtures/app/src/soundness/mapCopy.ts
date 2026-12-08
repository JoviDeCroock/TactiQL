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
