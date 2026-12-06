import { startQuery, type Todo } from '../graphql';

// A hook whose data its caller hands to a fragment function. A caller that reads what
// the fragment selects (see `later.tsx` in the tests) leaves the document as it is.
export function useFragmentTodo() {
  return startQuery().todo({ id: '1' })!;
}

export function readTodo(todo: Todo) {
  return [todo.text, todo.author?.name, todo.comments({ first: 2 }).map((comment) => comment.body)];
}
