import { startQuery } from '../graphql';

// An early return on data of the object the rest renders: only that data decides it.
export function EarlySameObject() {
  const q = startQuery();
  const todo = q.todo;
  if (!todo || todo.comments({ first: 5 }).length === 0) return <p>none</p>;
  return <ul>{todo.comments({ first: 6 }).map((comment) => <li key={comment.id}>{comment.text}</li>)}</ul>;
}

// An early return on another object's data: deciding it first could leave the list out.
export function EarlyOtherObject() {
  const q = startQuery();
  if (q.viewer.todoCount === 0) return <p>none</p>;
  return <ul>{q.todos.map((todo) => <li key={todo.id}>{todo.comments({ first: 7 }).length}</li>)}</ul>;
}
