import { defineQuery, type Status } from './graphql.ts';

/** The todos with a status, or all of them: what is fetched is what the readers read. */
export const todosByStatus = defineQuery((query, status: Status | null = null) => query.todos({ status }));

/** Who runs the report. */
export const viewer = defineQuery((query) => query.viewer);
