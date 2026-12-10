import { Later, startQuery, type Todo } from '../graphql';

// For AP-b: a component a parameter names (`(Read) => <Read todo={todo} />`) inside <Later>. Both components' reads are
// fetched, but NOGQL1345 says the <Later> defers nothing, and they come with the first part: no @defer.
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
