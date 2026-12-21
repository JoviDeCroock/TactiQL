import { computed, signal } from '@preact/signals';
import { connect, defineQuery } from './graphql';
import { localFetch } from './server';

/** Who is signed in: their token, or `null`. */
export const token = signal<string | null>(null);

// The client starts with an empty cache. A new key also clears the form's
// draft and validation errors without putting a token in the component tree.
let nextKey = 0;
export const login = computed(() => {
  const value = token.value;
  if (!value) return null;
  const client = connect({
    url: '/graphql',
    fetch: localFetch,
    fetchOptions: { headers: { authorization: `Bearer ${value}` } },
    preferGetMethod: false,
  }).client;
  return { client, key: ++nextKey };
});

export const session = computed(() => login.value?.client ?? null);

/** The api of whichever client the session holds: it follows sign-in, sign-out and another account. */
export const api = connect(session);

export const viewer = defineQuery((query) => query.viewer);

/** Who is signed in, as signals: read in the header, outside the Provider. */
export const me = api.live(viewer);
