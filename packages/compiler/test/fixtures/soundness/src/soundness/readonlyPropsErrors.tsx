import { startQuery, type Todo } from '../graphql';

// Data typed by a library's mapped type over the project's (Readonly<P>, the props of a
// class component; Pick, Partial, ...) handed to a function that reads it: was silent, the
// fields it reads missing from the query; now TACTIQL1007 like the plain type.
function byline(props: { todo: Todo }) {
  return props.todo.author?.name ?? '';
}
function first(todos: readonly Todo[]) {
  return todos[0]?.author?.name ?? '';
}
function maybe(props: { todo?: Todo }) {
  return props.todo?.author?.name ?? '';
}
function keyed(todos: Record<string, Todo>) {
  return todos['a']?.author?.name ?? '';
}
function pair(todos: readonly [Todo, Todo]) {
  return todos[0].author?.name ?? '';
}
type Frozen<T> = { readonly [K in keyof T]: T[K] };

declare const frozen: Readonly<{ todo: Todo }>;
declare const picked: Pick<{ todo: Todo; extra: string }, 'todo'>;
declare const plain: { todo: Todo };
declare const partial: Partial<{ todo: Todo }>;
declare const required: Required<{ todo?: Todo }>;
declare const omitted: Omit<{ todo: Todo; extra: string }, 'extra'>;
declare const nonNull: NonNullable<{ todo: Todo } | null>;
declare const awaited: Awaited<Promise<{ todo: Todo }>>;
declare const list: ReadonlyArray<Todo>;
declare const record: Record<'a' | 'b', Todo>;
declare const tuple: readonly [Todo, Todo];
declare const own: Frozen<{ todo: Todo }>;

export function useFrozen() {
  startQuery().todos({ limit: 3 });
  return byline(frozen);
}

export function usePicked() {
  startQuery().todos({ limit: 3 });
  return byline(picked);
}

export function usePlain() {
  startQuery().todos({ limit: 3 });
  return byline(plain);
}

export function useOthers() {
  startQuery().todos({ limit: 3 });
  return [maybe(partial), byline(required), byline(omitted), byline(nonNull), byline(awaited), first(list), keyed(record), pair(tuple), byline(own)];
}
