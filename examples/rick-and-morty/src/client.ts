import { signal } from '@preact/signals';
import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { ENDPOINT } from './endpoint';

let transport: typeof globalThis.fetch = (input, init) => globalThis.fetch(input, init);

/** Tests replay recorded responses instead of the network: call it before the app renders. */
export function replaceFetch(fetch: typeof globalThis.fetch): void {
  transport = fetch;
}

/**
 * The app's client, in a signal: urql's document cache and a fetch to the public endpoint.
 * queries.ts connects to the signal (`connect(client)`: its live query and preload run on the
 * client it holds), and Root provides its value to the components that start their own
 * queries. A test sets it to the fixture client: `client.value = mockClient(fixture)`.
 */
export const client = signal(new Client({ url: ENDPOINT, exchanges: [cacheExchange, fetchExchange], fetch: (input, init) => transport(input, init), preferGetMethod: false }));
