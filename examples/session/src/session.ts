import { computed, signal } from '@preact/signals';
import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { connect, defineQuery } from './graphql';
import { localFetch } from './server';

/** Who is signed in: their token, or `null`. */
export const token = signal<string | null>(null);

/** A client per token: a new account starts with an empty cache. */
export const session = computed(() =>
  token.value
    ? new Client({
        url: '/graphql',
        exchanges: [cacheExchange, fetchExchange],
        fetch: localFetch,
        fetchOptions: { headers: { authorization: `Bearer ${token.value}` } },
        preferGetMethod: false,
      })
    : null,
);

/** The api of whichever client the session holds: it follows sign-in, sign-out and another account. */
export const api = connect(session);

export const viewer = defineQuery((query) => query.viewer);

/** Who is signed in, as signals: read in the header, outside the Provider. */
export const me = api.live(viewer);
