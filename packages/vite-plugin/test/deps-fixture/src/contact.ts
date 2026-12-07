import type { Client } from '@urql/core';
import { connect } from './graphql';
import { viewer } from './queries';
import { key } from './selector';

export async function viewerContact(client: Client) {
  return (await connect(client).fetch(viewer))?.[key];
}
