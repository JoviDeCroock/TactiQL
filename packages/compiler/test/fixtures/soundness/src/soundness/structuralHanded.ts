import { startQuery, type Todo } from '../graphql';

// Functions that read todo 2 through a parameter typed by the plain values they read, where the data is handed to
// them: a type the call names (`formatAll<{ ... }>`), or the data's own type where the place gives it (a list's item,
// what a function of the project calls them with). Each returns 'todo 2' or its author's name.

function structFormatAll<V>(formats: { [key: string]: (value: V) => string }, value: V) {
  return Object.values(formats).map((format) => format(value)).join();
}
interface StructAuthored { author: { name: string } | null }

export function StructExplicitLiteral() {
  const todo = startQuery().todo({ id: '2' })!;
  return structFormatAll<{ text: string }>({ text: (t) => t.text }, todo);
}

export function StructExplicitInterface() {
  const todo = startQuery().todo({ id: '2' })!;
  return structFormatAll<StructAuthored>({ name: (t) => t.author?.name ?? '' }, todo);
}

function structRun<V>(f: (value: V) => string, value: V) {
  return f(value);
}

export function StructAlongside() {
  const todo = startQuery().todo({ id: '2' })!;
  return structRun((t: { text: string }) => t.text, todo);
}

function structWithTodo(f: (todo: Todo) => string) {
  const todo = startQuery().todo({ id: '2' })!;
  return f(todo);
}

export function StructBound() {
  return structWithTodo((t: Pick<StructAuthored, 'author'>) => t.author?.name ?? '');
}

export function StructListItem() {
  const todos = [startQuery().todo({ id: '2' })!];
  return todos.map((t: { text: string } & { done: boolean }) => t.text + ' ' + String(t.done)).join();
}

export function StructListNested() {
  const todos = [startQuery().todo({ id: '2' })!];
  return todos.map((t: { author: { name: string } | null }) => t.author?.name ?? '').join();
}

export function StructListFilter() {
  const todos = [startQuery().todo({ id: '2' })!];
  return String(todos.filter((t: { done: boolean } | null) => !!t?.done).length);
}

// A method signature's parameters are bivariant: the checker infers `V` from the function's own type there, so the data
// is what the call hands alongside for `V`.
function structRunMethod<V>(config: { get(value: V): string }, value: V) {
  return config.get(value);
}
export function StructMethodSignature() {
  const todo = startQuery().todo({ id: '2' })!;
  return structRunMethod({ get: (t: { text: string }) => t.text }, todo);
}
