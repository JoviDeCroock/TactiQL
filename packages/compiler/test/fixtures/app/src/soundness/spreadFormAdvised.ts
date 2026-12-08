import { startQuery, type Todo } from '../graphql';

// What the message of spreadFormErrors.ts says to write.
type More = { first?: number | null };
function comments(todo: Todo, first: number | null | undefined) {
  return todo.comments({ first }).map((comment) => comment.id);
}
export function Fragment(p: { more?: More }) {
  const first = typeof p.more === "object" && p.more !== null && "first" in p.more ? p.more.first : 1;
  return startQuery().todos({ limit: 1 }).map((todo) => comments(todo, first));
}
