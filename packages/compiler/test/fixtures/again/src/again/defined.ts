import { defineQuery } from '../graphql';

/** A few todos, fetched by a server component (api.fetch): each row reads its todo again (definedRows.tsx). */
export const someTodos = defineQuery((query) => query.todos);
