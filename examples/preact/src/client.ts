import { Client, cacheExchange, fetchExchange, subscriptionExchange } from '@urql/core';
import { localFetch, localSubscription } from './server';

export function createClient(): Client {
  return new Client({
    url: 'http://localhost/graphql',
    exchanges: [cacheExchange, fetchExchange, subscriptionExchange({ forwardSubscription: localSubscription })],
    fetch: localFetch,
    preferGetMethod: false,
  });
}
