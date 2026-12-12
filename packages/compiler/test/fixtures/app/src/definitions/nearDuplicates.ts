import { defineQuery } from '../graphql';

/** Not the same query (TACTIQL1094): one argument is computed differently, one field is under a condition. */
export const firstRows = defineQuery((query, n: number) => query.todos({ limit: n }));
export const nextRows = defineQuery((query, n: number) => query.todos({ limit: n + 1 }));
export const oneRow = defineQuery((query) => query.todos({ limit: 1 }));
export const maybeOneRow = defineQuery((query, show: boolean) => (show ? query.todos({ limit: 1 }) : null));
