import { startQuery, type Todo } from '../graphql';

// A structured clone of the query's data: the whole object copied, as a worker or another window is sent it.
function ShowCopy({ todo }: { todo: Todo }) {
  return <p>{todo.tags.join(', ')}</p>;
}
export function StructuredClone() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const copy = structuredClone(todo);
  return <p>{copy.text}</p>;
}
export function StructuredClonePassed() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <ShowCopy todo={structuredClone(todo)} />;
}
export function ClonePosted({ worker }: { worker: Worker }) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  worker.postMessage(structuredClone(todo));
  return <p>{todo.done ? 'x' : ''}</p>;
}
export function Posted({ worker }: { worker: Worker }) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  worker.postMessage(todo);
  return null;
}
