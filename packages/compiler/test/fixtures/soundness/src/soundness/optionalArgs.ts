import { startQuery, type Todo } from '../graphql';

// A non-null field whose arguments are all optional reads as a plain property (no
// arguments), next to calls of it with arguments.
function bodies(todo: { comments: readonly { body: string }[] }) {
  return todo.comments.map((comment) => comment.body);
}

function count(todo: Todo) {
  return todo.comments.length;
}

export function Plain() {
  const todo = startQuery().todo({ id: '1' })!;
  return [count(todo), todo.comments({ first: 1 }).length, todo.comments().length, bodies(todo)];
}
