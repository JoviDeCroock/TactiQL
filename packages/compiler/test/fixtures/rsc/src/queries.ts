import { defineQuery } from './graphql';

export const todoById = defineQuery((query, id: string) => query.todo({ id }));
export const commentsOf = defineQuery((query, id: string) => query.todo({ id })?.comments({ first: 5 }) ?? []);
export const viewer = defineQuery((query) => query.viewer);
