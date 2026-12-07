import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { ENDPOINT } from './endpoint';

let transport: typeof globalThis.fetch = (input, init) => globalThis.fetch(input, init);

/** Tests replay recorded responses instead of the network: call it before the app renders. */
export function replaceFetch(fetch: typeof globalThis.fetch): void {
  transport = fetch;
}

/**
 * The app's one client: urql's document cache and a fetch to the public endpoint. The live
 * queries in queries.ts run on it, and Root provides it to the components that start their own.
 */
export const client = new Client({ url: ENDPOINT, exchanges: [cacheExchange, fetchExchange], fetch: (input, init) => transport(input, init), preferGetMethod: false });
