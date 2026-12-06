import { defineQuery } from './graphql';

/** One todo by id. TodoDetails reads it; TodoList preloads it when a todo is hovered. */
export const todoDetails = defineQuery((query, id: string) => query.todo({ id }));
