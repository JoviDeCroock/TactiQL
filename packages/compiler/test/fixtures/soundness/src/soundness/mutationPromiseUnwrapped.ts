import { startMutation, type Todo } from '../graphql';

// The promise awaited, taken in .then (also written ['then']) or unwrapped by use(): the result's fields are selected (QA12 #4, #5).
export function NamedThen(text: string) {
  const mutation = startMutation();
  return mutation.addTodo({ text }).then((todo) => todo.author?.name);
}

export function BracketThen(text: string) {
  const mutation = startMutation();
  return mutation.addTodo({ text })['then']((todo) => todo.author?.name);
}

export async function All(text: string) {
  const mutation = startMutation();
  const [todo] = await Promise.all([mutation.addTodo({ text })]);
  return todo.author?.name;
}

export async function SeparateAwait(text: string) {
  const mutation = startMutation();
  const pending = mutation.addTodo({ text });
  const todo = await pending;
  return todo.author?.name;
}

export async function ReturnedAwaited(text: string) {
  const mutation = startMutation();
  const send = () => mutation.addTodo({ text });
  return (await send()).author?.name;
}

declare function use<T>(promise: Promise<T>): T;
export function Use(text: string) {
  const mutation = startMutation();
  const todo: Todo = use(mutation.addTodo({ text }));
  return todo.author?.name;
}

export function Void(text: string) {
  const mutation = startMutation();
  void mutation.addTodo({ text });
}
