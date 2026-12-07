import { cache } from 'react';
import { connect } from './graphql';

/**
 * A client per request on the server (React's cache() keeps one per request), made with
 * connect(options) so that <Hydrate> can send what it fetched to the browser. Its headers
 * (a server's credentials) stay on the server: the browser's client gets the url only.
 */
export const getApi = cache(() =>
  connect({
    url: process.env.API_URL ?? `http://localhost:${process.env.PORT ?? 3000}/graphql`,
    preferGetMethod: false,
    fetchOptions: { headers: { authorization: `Bearer ${process.env.API_TOKEN ?? 'server-token'}` } },
  }),
);
