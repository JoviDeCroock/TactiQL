import type { Todo } from '../graphql';

/** Takes schema data as any: what it reads is not followed. */
export function describeAny(todo: any) {
  return `${todo.text}`;
}

/** Takes it as unknown and casts it back: the cast fetches nothing. */
export function describeUnknown(todo: unknown) {
  return (todo as Todo).text;
}

function isTodo(value: unknown): value is Todo {
  return typeof value === 'object' && value !== null && '__typename' in value;
}

/** Or narrows it back with a type predicate. */
export function describeNarrowed(todo: unknown) {
  return isTodo(todo) ? todo.done : false;
}
