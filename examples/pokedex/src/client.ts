import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { ENDPOINT } from './endpoint';

/** urql's document cache and a fetch to the public endpoint. Tests pass a fetch that replays recordings. */
export function createClient(fetch?: typeof globalThis.fetch): Client {
  return new Client({ url: ENDPOINT, exchanges: [cacheExchange, fetchExchange], fetch, preferGetMethod: false });
}
