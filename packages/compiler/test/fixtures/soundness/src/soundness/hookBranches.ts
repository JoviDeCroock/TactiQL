import { startMutation, startQuery, useAction, type Todo } from '../graphql';

// A hook that returns one of two things (AP-f 3): callers read what either holds, as for a
// component that renders one of two children. Each runs against the server with the guard on.

const second = () => startQuery().todos({ limit: 2 })[1]!;

// One of two actions: `run` is called with the todo, and what either action reads of it is selected.
function useEither(byText: boolean) {
  const mutation = startMutation();
  const [byId] = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.done ? todo.id : '' }, { refetch: false }));
  const [byTitle] = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.text }, { refetch: false }));
  return byText ? byTitle : byId;
}
export async function EitherAction(byText: boolean) {
  const run = useEither(byText);
  return run(second());
}

// An early return of another action.
function useEarly(byText: boolean) {
  const mutation = startMutation();
  const [byId] = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.done ? todo.id : '' }, { refetch: false }));
  const [byTitle] = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.text }, { refetch: false }));
  if (byText) return { run: byTitle };
  return { run: byId };
}
export async function EarlyAction(byText: boolean) {
  const { run } = useEarly(byText);
  return run(second());
}

// The caller's own action, or the hook's (`own ?? fallback`): the caller passes none.
function useMaybe(own?: (todo: Todo) => Promise<boolean | undefined>) {
  const mutation = startMutation();
  const [fallback] = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.done ? todo.id : '' }, { refetch: false }));
  return own ?? fallback;
}
export async function FallbackAction() {
  const run = useMaybe();
  return run(second());
}

// One of two of its parameters: what the caller reads is selected on both.
function usePick<T>(first: boolean, a: T, b: T) {
  return first ? a : b;
}
export function PickParameter(first: boolean) {
  const q = startQuery();
  return usePick(first, q.todo({ id: '1' })!, q.todo({ id: '2' })!).text;
}

function useOr<T>(a: T | undefined, b: T) {
  return a ?? b;
}
export function OrParameter() {
  const q = startQuery();
  return useOr(q.todo({ id: '9' }) ?? undefined, q.todo({ id: '2' })!).text;
}

// Data of the hook's own query, one field or another: each under the condition, as @include.
function usePerson(mine: boolean) {
  const q = startQuery();
  return mine ? q.viewer : q.todo({ id: '2' })?.author;
}
export function OwnQuery(mine: boolean) {
  return usePerson(mine)?.name;
}

// An early return of an empty list.
function useList(on: boolean) {
  const q = startQuery();
  if (!on) return [];
  return q.todos({ limit: 2 });
}
export function EarlyEmpty(on: boolean) {
  return useList(on).map((todo) => todo.text);
}
