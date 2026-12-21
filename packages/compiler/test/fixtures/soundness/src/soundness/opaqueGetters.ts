import { startQuery } from '../graphql';

export function Json() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const get: () => unknown = () => todo;
  return JSON.stringify(get());
}

export function CastBox() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  function get(): unknown { return { item: todo }; }
  return (get() as any).item.author?.name;
}

export function Escape() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  function get(): unknown { return todo; }
  return () => get();
}
