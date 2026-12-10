import { startQuery, type Todo } from '../graphql';

// A fragment's arguments are what its callers pass: a member written by several members of its arguments object is not one of them.
type More = { first?: number | null };
function comments(todo: Todo, p: { more?: More }) {
  return todo.comments({ first: 1, ...p.more }).map((comment) => comment.id);
}
export function Fragment(p: { more?: More }) {
  return startQuery().todos({ limit: 1 }).map((todo) => comments(todo, p));
}
