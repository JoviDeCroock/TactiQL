import { computed, signal } from '@preact/signals';
import { connect, defineQuery } from './graphql';
import { localFetch } from './server';

/** Who is signed in: their token, or `null`. */
export const token = signal<string | null>(null);

/**
 * A client per token: a new account starts with an empty cache. Made by connect(options)
 * (cacheExchange and fetchExchange by default), so that a <Hydrate> can restore into it.
 */
export const session = computed(() =>
  token.value
    ? connect({
        url: '/graphql',
        fetch: localFetch,
        fetchOptions: { headers: { authorization: `Bearer ${token.value}` } },
        preferGetMethod: false,
      }).client
    : null,
);

/** The api of whichever client the session holds: it follows sign-in, sign-out and another account. */
export const api = connect(session);

export const viewer = defineQuery((query) => query.viewer);

/** Who is signed in, as signals: read in the header, outside the Provider. */
export const me = api.live(viewer);
