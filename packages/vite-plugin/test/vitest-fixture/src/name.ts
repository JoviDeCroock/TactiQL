import type { Client } from '@urql/core';
import { connect } from './graphql';
import { viewer } from './queries';

export async function viewerName(client: Client) {
  const user = await connect(client).fetch(viewer);
  return user?.name;
}
