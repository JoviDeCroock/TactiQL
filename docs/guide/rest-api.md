# A REST API without a GraphQL server

TactiQL needs a GraphQL schema, not a GraphQL server. This page shows how to run every query in the
browser, against resolvers that call your REST API. [`examples/rest`](../../examples/rest/README.md)
is a complete app built this way.

## Set it up

1. Write a `schema.graphql` with the types and fields your components should read.
2. Install urql's exchange that runs operations in place, and `graphql`:

   ```sh
   npm install @urql/exchange-execute graphql
   ```

3. Put `executeExchange` where `fetchExchange` was in your client:

```ts example rest
// src/client.ts
import { Client, cacheExchange } from '@urql/core';
import { executeExchange } from '@urql/exchange-execute';
import { buildSchema } from 'graphql';
import sdl from '../schema.graphql?raw';
import { Rest, rootValue } from './resolvers';

const schema = buildSchema(sdl);

/**
 * `executeExchange` in the place of `fetchExchange`: it runs each operation here, against the
 * resolvers, and they call the REST API. Nothing is sent to `url`. Tests pass a fetch of their own.
 */
export function createClient(fetch: typeof globalThis.fetch = globalThis.fetch.bind(globalThis)): Client {
  return new Client({
    url: '/graphql',
    exchanges: [cacheExchange, executeExchange({ schema, rootValue, context: () => new Rest(fetch) })],
  });
}
```

4. Write a resolver for each field that needs a call. A resolver is an ordinary function that calls
   `fetch`.

Make a relation a function, as `author` and `comments` are in the example's
[`src/resolvers.ts`](../../examples/rest/src/resolvers.ts#L34-L39). It then runs only when a query
selects the field. A list that shows titles calls `/posts`. The call to `/users/…` starts once a
component reads `post.author.name`.

Components, mutations and the cache work as they do with a server. The exchange runs subscriptions
too, so they need no `subscriptionExchange`.

## Before you choose it

- **The browser makes every call.** A list of 50 posts with their authors is one call for the posts,
  then one per author. The example's `Rest` class asks for each path once per operation. If your API
  has an endpoint that takes several ids, batch them there.
- **A refetch repeats the calls.** After a mutation, a query that is asked again makes all its calls
  again.
- **It saves calls, not bytes.** The REST API still sends whole objects.
- **It adds to the bundle.** `graphql` and the exchange add about 44 kB gzipped to the example's
  production build.
- **The documents must ship.** Leave out [`stripDocuments`](persisted.md). Without the query text
  there is nothing to run, and every query fails.
- **[`<Later>`](later.md#a-slow-part-of-a-page) does not work.** The exchange does not run `@defer`,
  and it fails every query when the schema declares the directive. Give a slow part
  [a query of its own](later.md#without-defer-a-query-of-its-own) instead.
- **Vitest needs one copy of `graphql`.** Add
  `server: { deps: { inline: ['@urql/exchange-execute'] } }` to `test`, as the example's
  [`vitest.config.ts`](../../examples/rest/vitest.config.ts) does. Otherwise `graphql` throws
  `Cannot use GraphQLSchema "…" from another module or realm`.

When the calls or the bundle become a problem, move the schema and the resolvers to a server or a
worker, and put `fetchExchange` back in the client. The components do not change.

---

Next: [Adopting TactiQL](adopting.md) · [All guides](README.md)
