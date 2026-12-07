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

/** Two ad-hoc queries in flight capturing an object: each reads the properties as of its own call. */
export function launchObject(client: Client, settings: { limit: number; nested: { size: number } }) {
  const api = connect(client);
  const start = () => api.query((query) => ({ count: query.todos({ limit: settings.limit }).length, limit: settings.limit, size: settings.nested.size }));
  const first = start();
  settings.limit = 2;
  settings.nested.size = 4;
  return [first, start()];
}
