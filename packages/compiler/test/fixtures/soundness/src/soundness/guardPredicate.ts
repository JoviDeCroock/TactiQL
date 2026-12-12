import { startQuery, type Todo } from '../graphql';

// A read under a type predicate's check (SOUNDNESS.md, guardContext): `tactiql why` takes the predicate as the
// document's own condition, as it does `todo.__typename === 'Todo'`, and lists no guard dropped there.

function isDone(todo: Todo): todo is Todo & { done: true } {
  return todo.done;
}

export function DoneText() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  if (isDone(todo)) return todo.text;
  return '';
}
