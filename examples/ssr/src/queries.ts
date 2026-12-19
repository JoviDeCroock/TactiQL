import { defineQuery } from './graphql';

/** The visitor signed in by their cookie, or null. */
export const viewer = defineQuery((query) => query.viewer);
/** The latest three todos. */
export const latest = defineQuery((query) => query.todos({ limit: 3 }));
