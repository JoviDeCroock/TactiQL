import type { Client } from '@urql/core';
import { connect } from './graphql';
import { viewer } from './queries';

/** The reader the tests edit: they make it read another field of the viewer. */
export async function viewerContact(client: Client) {
  const user = await connect(client).fetch(viewer);
  return user?.name;
}
