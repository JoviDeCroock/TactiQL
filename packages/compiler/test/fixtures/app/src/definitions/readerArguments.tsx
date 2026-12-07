import { defineQuery, startQuery, type Todo } from '../graphql';

/** A definition run in a component that passes its own prop on as a field argument of a child. */
export const todoQuery = defineQuery((query, id: string) => query.todo({ id: `todo:${id}` }));

function Comments({ todo, first }: { todo: Todo; first: number }) {
  return todo.comments({ first }).map((comment) => comment.body);
}

export function TodoPage({ id, first }: { id: string; first: number }) {
  const todo = startQuery(todoQuery, id);
  return todo ? Comments({ todo, first }) : null;
}
