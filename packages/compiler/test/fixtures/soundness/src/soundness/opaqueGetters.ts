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

export function Stored() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  let value: unknown;
  value = todo;
  const rows: unknown[] = [todo];
  const box: { item: unknown } = { item: todo };
  return [
    (value as any).author?.name,
    (rows[0] as any).author?.name,
    (box.item as any).author?.name,
  ];
}
