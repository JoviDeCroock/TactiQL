import { defineQuery } from './graphql';

export const todoById = defineQuery((query, id: string) => query.todo({ id }));
export const commentsOf = defineQuery((query, id: string) => query.todo({ id })?.comments({ first: 5 }) ?? []);
export const viewer = defineQuery((query) => query.viewer);
/** The todo a page streams to its children as a promise. */
export const promised = defineQuery((query) => query.todo({ id: 'streamed' }));
