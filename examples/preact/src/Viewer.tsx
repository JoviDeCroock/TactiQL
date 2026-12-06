import type { Client } from '@urql/core';
import { connect, defineQuery, startQuery } from './graphql';

/**
 * The signed-in user, defined once: components and plain functions run the same query,
 * and what each one reads is merged into it.
 */
export const viewer = defineQuery((query) => query.viewer);

export function useViewer() {
  return startQuery(viewer);
}

export function Greeting() {
  const me = useViewer();
  return <p>Hello, {me.name}.</p>;
}

export function Avatar() {
  const me = useViewer();
  return <img src={me.avatar({ size: 32 })} alt={me.name} width={32} height={32} />;
}

/** Outside any component: the page title, from the cache when a render already fetched it. */
export async function titleFor(client: Client): Promise<string> {
  const me = await connect(client).fetch(viewer, { requestPolicy: 'cache-first' });
  return `Todos of ${me.name}`;
}
