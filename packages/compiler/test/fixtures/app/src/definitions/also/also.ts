import { connect, defineQuery, type Client } from '../../graphql';
import { todo } from '../queries';

// A member of a module-level const is evaluated when the definition runs.
const page = { limit: 20 };
export const listed = defineQuery((query) => query.todos({ limit: page.limit }).map((each) => each.text));

// Nested functions that return a fetch are ordinary code, in a module that also queries.
export function later(client: Client) {
  const api = connect(client);
  const fetchLater = () => () => api.fetch(todo, 'a');
  return { fetchLater, texts: api.query((query) => query.todos({ limit: 1 }).map((each) => each.text)) };
}
