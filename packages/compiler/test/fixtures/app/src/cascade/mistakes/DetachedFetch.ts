import { connect, type Client } from '../../graphql';
export function DetachedFetch(client: Client) {
  const { fetch } = connect(client); // mistake
  return fetch;
}
