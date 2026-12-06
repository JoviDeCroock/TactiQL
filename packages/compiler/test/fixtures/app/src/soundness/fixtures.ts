import type { Todo } from '../graphql';

// A component's reads, as a test runs them on a fixture of mock(): literal arguments,
// arguments from a parameter, a plain field and a nested object.
export function Card(todo: Todo, size: number) {
  return [todo.text, todo.comments({ first: 2 }).map((comment) => comment.body), todo.author.avatar({ size }), todo.note({ locale: "nl" })];
}
