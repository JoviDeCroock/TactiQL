import { defineQuery, startQuery, type Status, type Todo } from '../graphql';

/** The argument is the field's arguments: each property is the argument of its name. */
export const byId = defineQuery((query, args: { id: string }) => query.todo(args));
export const page = defineQuery((query, args: { first: number; after: string | null }) => query.todoPages(args));
export const someTodos = defineQuery((query, filter: { limit?: number; status: Status }) => query.todos(filter));

/** A component's prop, in its fragment and in its own query. */
export function Rows({ filter }: { filter: { limit: number; offset: number } }) {
  const query = startQuery();
  return query.todos(filter).map((todo) => todo.text);
}

/** In a fragment: the members of a parameter are its arguments. */
export function Comments({ todo, options }: { todo: Todo; options: { first: number } }) {
  return todo.comments(options).map((comment) => comment.body);
}

export function List() {
  const query = startQuery();
  return query.todos({ limit: 2 }).map((todo) => Comments({ todo, options: { first: 1 } }));
}
