/**
 * `<Hydrate api={api}>`: sends what a server's client fetched to the browser. Renders the
 * client component `HydrateClient` with the results, which restores them into the tab's client.
 */
import { createElement, type ReactNode } from 'react';
import type { Client } from '@urql/core';
import { HydrateClient } from './hydrate-client.ts';
import { settled, takeHydration } from './hydration.ts';

export interface HydrateProps {
  /** The request's api, made by `connect(options)`. */
  api: { readonly client: Client };
  /**
   * The GraphQL endpoint as the browser reaches it, when the server uses another one (an
   * address inside the network). By default the `url` the api was made with.
   */
  url?: string;
  children?: ReactNode;
}

/**
 * Sends the results of the definitions the request's api fetched and preloaded, since the
 * `<Hydrate>` before it, to the browser: client components below that run them with
 * `startQuery(definition, arg)` render them without a request. In a server component it
 * waits for the preloads started before it.
 */
export async function Hydrate({ api, url, children }: HydrateProps): Promise<ReactNode> {
  await settled(api.client);
  return createElement(HydrateClient, { ...takeHydration(api.client, url), children });
}

/**
 * `<Hydrate>` outside React Server Components (server rendering of your own): sends what
 * is in when it renders; preloads still on their way are left out.
 */
export function HydrateNow({ api, url, children }: HydrateProps): ReactNode {
  return createElement(HydrateClient, { ...takeHydration(api.client, url), children });
}
