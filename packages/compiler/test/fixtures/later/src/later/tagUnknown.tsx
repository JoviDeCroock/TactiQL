import { Later, startQuery, type Todo } from '../graphql';

/** A list the compiler cannot see into: a prop. */
export function FromProp({ id, list }: { id: string; list: ((props: { todo: Todo }) => unknown)[] }) {
  const todo = startQuery().todo({ id });
  if (!todo) return null;
  return <article><h1>{todo.text}</h1>{list.map((Read) => <Later pending="…"><Read todo={todo} /></Later>)}</article>;
}
