import type { Todo, User } from './graphql';
import { details, included, more } from './queries';

// A guard on a module-level signal in a function that receives the live data (S1 frag-include).
function row(todo: Todo) {
  return [todo.text, details.value && todo.author?.name];
}

// Two fragment functions down (nested-guard), on peek() (peek-guard) and on a module-level computed (computed-guard).
function who(user: User) {
  return details.value ? user.avatar({ size: 8 }) : user.id;
}
function nested(todo: Todo) {
  return [todo.author ? who(todo.author) : null, details.peek() ? todo.tags : todo.id, more.value ? todo.note() : null];
}

export function view() {
  const todo = included.data.value;
  return todo ? [row(todo), nested(todo)] : null;
}

// A Preact component: the README's "Preact signals" pattern under a live query (and-details).
function Tags({ todo }: { todo: Todo }) {
  return <p>{todo.id} {details.value && todo.done}</p>;
}
export function App() {
  const todo = included.data.value;
  return todo ? <Tags todo={todo} /> : <p>Loading</p>;
}
