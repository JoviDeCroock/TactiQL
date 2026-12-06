import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { localFetch } from './server';

export function createClient(): Client {
  return new Client({
    url: 'http://localhost/graphql',
    exchanges: [cacheExchange, fetchExchange],
    fetch: localFetch,
    preferGetMethod: false,
  });
}
