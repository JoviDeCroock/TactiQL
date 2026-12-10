import { Later, startQuery, type Todo } from '../graphql';

// A component a parameter names (`(Read) => <Read todo={todo} />`) inside <Later>: a part for each component it may be.
const ReadText = ({ todo }: { todo: Todo }) => <span>{todo.text}</span>;
const ReadDone = ({ todo }: { todo: Todo }) => <span>{String(todo.done)}</span>;
const readers = [ReadText, ReadDone];

export function EachLater() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return readers.map((Read) => <Later pending="…"><Read todo={todo} /></Later>);
}

// The same components by name: deferred.
export function NamedLater() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Later pending="…"><ReadText todo={todo} /><ReadDone todo={todo} /></Later>;
}
