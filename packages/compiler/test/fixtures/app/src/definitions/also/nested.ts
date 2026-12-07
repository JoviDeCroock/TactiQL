import { connect, type Client } from '../../graphql';
import { todo } from '../queries';

// A helper that only makes a function running a fetch, called in the callback of api.query(): fine.
export async function harmless(client: Client) {
  const api = connect(client);
  const later = () => () => api.fetch(todo, 'a');
  return api.query((query) => ({ name: query.viewer?.name, later: typeof later() }));
}
