/**
 * The normalized cache, as an opt-in: `normalizedCache(options)` is Graphcache's
 * `cacheExchange(options)` with what tactiql needs around a normalized cache, in one exchange.
 * `connect({ url })` uses urql's document cache, and an app that never imports this entry ships
 * none of it, nor Graphcache.
 *
 * ```ts
 * import { connect } from '@tactiql/runtime';
 * import { normalizedCache } from '@tactiql/runtime/graphcache';
 * import { fetchExchange } from '@urql/core';
 * import { graphcache } from './graphql.cache';
 *
 * export const api = connect({ url: '/graphql', exchanges: [normalizedCache({ ...graphcache }), fetchExchange] });
 * ```
 *
 * What the exchange holds, in order: in a client TactiQL makes, the config's directive values kept
 * apart (isolation.ts: an operation in other values than the client's goes past the normalized
 * cache); Graphcache; `afterCacheExchange()` right after it. Making it installs the store of mutations too
 * (`installMutations()`): Graphcache answers a query sent while a mutation runs with no data, and
 * the store follows every mutation, the app's own `client.mutation()` included, to ask it again.
 */
import { composeExchanges, mapExchange, type Exchange } from '@urql/core';
import { cacheExchange, type CacheExchangeOpts } from '@urql/exchange-graphcache';
import { features } from './features.ts';
import { isolate, withholds } from './isolation.ts';
import { installMutations } from './mutations.ts';
import { inTactiqlClient } from './directives.ts';
import { afterCacheOf, holdsAfterCache, mayComeInParts } from './reasons.ts';

/**
 * Graphcache's `cacheExchange(options)`, followed by tactiql: in place of it in the client's
 * exchanges, `connect({ exchanges })` or `new Client({ exchanges })`, right before what sends
 * (`fetchExchange`). Given an exchange instead of options, it is that one: Graphcache's
 * `offlineExchange(options)`.
 */
export function normalizedCache<C extends Partial<CacheExchangeOpts>>(options?: C | Exchange): Exchange {
  installNormalizedCache();
  const cache = typeof options === 'function' ? options : cacheExchange(options);
  // In a client TactiQL makes (`connect(options)`, `mockClient()`), the one that keeps the directive values apart.
  return inTactiqlClient(holdsAfterCache(composeExchanges([cache, afterCacheOf(true)])), holdsAfterCache(composeExchanges([isolate(cache), afterCacheOf(true)])));
}

/** Fills the runtime's slot for a normalized cache, and the store of mutations: installing it twice keeps the first. */
function installNormalizedCache(): void {
  installMutations();
  features.normalized ??= { withholds };
}

/**
 * Opt in on a client that rejects partial query data. Put this after normalizedCache()
 * and before fetchExchange. A failed child can make its parent null, with the error
 * path pointing at the child. Writing that answer to Graphcache can tell other readers
 * that the parent is missing. Give the cache and caller the failure without the data.
 * Leave queries that may arrive in parts alone, including stripped documents.
 */
export const rejectPartialQueries: Exchange = input => mapExchange({
  onResult(result) {
    if (result.operation.kind !== 'query' || !result.error?.graphQLErrors.length || result.data == null ||
        result.hasNext || mayComeInParts(result.operation)) return result;
    return { ...result, data: undefined };
  },
})(input);
