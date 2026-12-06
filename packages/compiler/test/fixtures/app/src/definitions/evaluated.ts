import { connect, defineQuery, type Client } from '../graphql';

let calls = 0;
const next = () => ++calls;

/** A default inside the destructured argument, evaluated once per run: what is read is what was sent. */
export const counted = defineQuery((query, { limit = next() }: { limit?: number } = {}) => ({ rows: query.todos({ limit }), limit }));

/** Two ad-hoc queries in flight: each reads the values captured by its own call. */
export function launch(client: Client) {
  const api = connect(client);
  let limit = 1;
  const start = () => api.query((query) => ({ count: query.todos({ limit }).length, limit }));
  const first = start();
  limit = 2;
  return [first, start(), calls];
}
