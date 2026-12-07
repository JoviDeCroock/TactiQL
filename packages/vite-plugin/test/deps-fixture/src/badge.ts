import type { Client } from '@urql/core';
import { connect } from './graphql';
import { viewer } from './queries';
import { label } from './label';

export async function viewerBadge(client: Client) {
  const user = await connect(client).fetch(viewer);
  return user ? label(user) : '';
}
