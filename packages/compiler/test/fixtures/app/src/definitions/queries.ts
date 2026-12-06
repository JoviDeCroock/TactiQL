import { defineQuery, type Status } from '../graphql';

const PAGE = 10;

/** One todo by id: its readers decide what is fetched. */
export const todo = defineQuery((query, id: string) => query.todo({ id }));

/** A filtered list, with a default argument. */
export const todos = defineQuery((query, { status, page = 0 }: { status: Status | null; page?: number } = { status: null }) =>
  query.todos({ status, limit: PAGE, offset: page * PAGE }));

/** No argument. */
export const viewer = defineQuery((query) => ({ me: query.viewer, recent: query.todos({ limit: 3 }) }));
