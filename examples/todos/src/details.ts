import { defineQuery } from './graphql';

/** One todo by id: the details panel and a page's header read it, a hover preloads it. */
export const todoDetails = defineQuery((query, id: string) => query.todo({ id }));
