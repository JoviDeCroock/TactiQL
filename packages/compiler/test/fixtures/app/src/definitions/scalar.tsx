import { defineQuery, errorsOf, isStale, refetch, startQuery } from '../graphql';

/** A definition that returns a string: it has no identity the helpers could find it by. */
export const viewerName = defineQuery((query) => query.todos({ limit: 1, offset: 7 })[0]?.text ?? '');
/** One that returns a todo's text, or null. */
export const todoText = defineQuery((query, id: string) => query.todo({ id })?.text ?? null);

export function ViewerName() {
  const name = startQuery(viewerName, { partial: true, keepPrevious: true });
  return <button onClick={() => refetch(name)}>{name} {errorsOf(name).length} {String(isStale(name))}</button>;
}

export function TodoText({ id }: { id: string }) {
  const text = startQuery(todoText, id);
  return <button onClick={() => void refetch(text)}>{text}</button>;
}
