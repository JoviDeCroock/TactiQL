import type { Client } from '@urql/core';
import { badge } from './badge';
import { connect } from './graphql';

/** The parent: its query spreads the fragment of `badge`. */
export async function card(client: Client) {
  const user = await connect(client).query((query) => query.viewer);
  return user ? `${user.id} ${badge(user)}` : '';
}
