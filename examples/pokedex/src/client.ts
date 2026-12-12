import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { cacheExchange as graphcacheExchange } from '@urql/exchange-graphcache';
import { ENDPOINT } from './endpoint';
import { graphcache } from './graphql.cache';

/**
 * urql's document cache and a fetch to the public endpoint. Tests pass a fetch that replays
 * recordings. `{ cache: 'graphcache' }` (`?cache=graphcache` in the address) is the other
 * setup: Graphcache with the options tactiql generates from the schema (`graphql.cache.ts`).
 */
export function createClient(fetch?: typeof globalThis.fetch, { cache = 'document' }: { cache?: 'document' | 'graphcache' } = {}): Client {
  const caching = cache === 'graphcache' ? graphcacheExchange({ ...graphcache }) : cacheExchange;
  return new Client({ url: ENDPOINT, exchanges: [caching, fetchExchange], fetch, preferGetMethod: false });
}
