import { Client, cacheExchange } from '@urql/core';
import { executeExchange } from '@urql/exchange-execute';
import { buildSchema } from 'graphql';
import sdl from '../schema.graphql?raw';
import { Rest, rootValue } from './resolvers';

const schema = buildSchema(sdl);

/**
 * `executeExchange` in the place of `fetchExchange`: it runs each operation here, against the
 * resolvers, and they call the REST API. Nothing is sent to `url`. Tests pass a fetch of their own.
 */
export function createClient(fetch: typeof globalThis.fetch = globalThis.fetch.bind(globalThis)): Client {
  return new Client({
    url: '/graphql',
    exchanges: [cacheExchange, executeExchange({ schema, rootValue, context: () => new Rest(fetch) })],
  });
}
