import { cacheExchange, Client, fetchExchange } from 'urql';
import { normalizedCache } from '@tactiql/runtime/graphcache';
import { graphcache } from './graphql.cache';

/**
 * The app's urql client, as it was before TactiQL: its own exchanges. TactiQL's screen runs on it
 * as it is. `cache: 'graphcache'` is the other setup an urql app has: Graphcache with the
 * app's resolvers and updates, through `normalizedCache()` in place of Graphcache's own
 * `cacheExchange()`; `tactiql init` asked to spread the generated keys in (`graphcache`).
 */
export function createClient(fetch: typeof globalThis.fetch, { cache = 'document' }: { cache?: 'document' | 'graphcache' } = {}): Client {
  const caching = cache === 'graphcache'
    ? normalizedCache({
        ...graphcache,
        resolvers: { Query: { book: (_parent, args) => ({ __typename: 'Book', id: args.id as string }) } },
        updates: {
          Mutation: {
            addBook(_result, args, cache) {
              cache.invalidate('Query', 'books');
              cache.invalidate({ __typename: 'Author', id: args.authorId as string }, 'books');
            },
          },
        },
      })
    : cacheExchange;
  return new Client({ url: '/graphql', exchanges: [caching, fetchExchange], fetch, preferGetMethod: false });
}
