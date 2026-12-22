# Adopting TactiQL

Moving an urql, Graphcache, Apollo Client or Relay app over, one screen at a time.

## Starting with one feature in a large app

TactiQL loads the whole TypeScript project and analyses the part that can hold its data: the files
that import the generated module, directly or through other files, and everything those files
import. In the rest of the app it looks only at syntax and import paths, so moving one screen of a large app
needs no setup. A global declared with a schema type (`declare global { var viewer: User }`) is seen by every
file, so then it analyses every file.

If your first screens import much of the app and `tactiql check` is slow, you can give TactiQL a
smaller project while the app keeps its usual type check. To move the catalog first, create
`tsconfig.tactiql.json` next to the app’s tsconfig.

```json
{
  "extends": "./tsconfig.json",
  "include": ["src/catalog/**/*", "src/graphql.ts", "src/graphql.testing.ts"]
}
```

Set `tsconfig: 'tsconfig.tactiql.json'` in `tactiql.config.ts`. If your app uses
`tsconfig.app.json`, extend that file instead. Include any global declarations
the app needs and adjust the generated file names to match your config.

TypeScript follows imports from the catalog, including shared components and
helpers in other folders. Include every other file that reads or passes TactiQL
data, too. For example, if a parent screen passes a result to the catalog, add
the parent to `include`. At the boundary with the old client, pass plain values
such as an id.

Run `npx --no -- tactiql codegen --snapshot`, review the requests, then run
`npx --no -- tactiql check` and build the app. The check covers the selected
project. If the bundler finds a direct import of `startQuery` in a file outside
it, [TACTIQL1265](errors.md) names the file to add. Expand `include` as you move
screens over, then switch back to the app’s tsconfig.

## Adopting TactiQL in an app that uses urql

Move one screen and keep the rest of the app on urql: TactiQL runs on urql, so the screen runs on
the app's own client. In an npm app, use the [source installer](setup.md#setup).
With a TactiQL checkout at `../TactiQL`, run these commands from the app directory:

```sh
node ../TactiQL/scripts/install.mjs
npx --no -- tactiql init            # --dry-run first shows what it would do, and writes nothing
```

The app keeps its TypeScript (5.x too), its `tsc` and its lint: the compiler runs on `tsrs`,
which `@tactiql/compiler` brings, and what it generates type-checks under 5.x. `tactiql init`
prints every decision it takes. It finds the schema (else `tactiql init --schema <url>`
introspects the endpoint; `--header "Authorization: Bearer $TOKEN"` is sent and written
nowhere), the tsconfig that includes `src/` (a `tsconfig.json` that only references
`tsconfig.app.json` is followed; a `baseUrl` in it, which TypeScript 7 dropped, the compiler does
not follow, and init says what to write instead: `paths`), adds `tactiql()` to `vite.config.ts` when the edit is
unambiguous and prints the two lines otherwise, adds the generated files to the
`globalIgnores([...])` of an ESLint config that has one (as create-vite's does; ESLint's default
settings warn about their `/* eslint-disable */` otherwise) and says to elsewhere, and finds the app's urql `Provider` and
client: it adds no second client. It writes `tactiql.config.ts`, `src/graphql.ts` (and
`graphql.testing.ts`; with an app's own Graphcache client `graphcache: true` in the config and `graphql.cache.ts`) and `src/QueryRoot.tsx`, nothing
the app already has, and prints the first component to write, on the schema's first query
field. Run again, it writes nothing. Once the first screen reads data, `tactiql codegen
--snapshot` writes the operations snapshot, `tactiql.operations.graphql`, which `tactiql codegen`
and the Vite plugin keep from then on; commit it, and a pull request shows what a change
costs ([What a change costs](costs.md#what-a-change-costs)).

One screen before and after ([`examples/adopt-urql`](../../examples/adopt-urql/README.md) runs both,
on one client, with tests):

```tsx fragment
// Before: src/BookDetails.tsx on urql
const BookQuery = gql`
  query Book($id: ID!) {
    book(id: $id) { id title year author { id name } }
  }
`;

export function BookDetails({ id }: { id: string }) {
  const [{ data, fetching, error }] = useQuery<BookData>({ query: BookQuery, variables: { id } });
  if (fetching) return <p>Loading book…</p>;
  if (error) return <p role="alert">{error.message}</p>;
  if (!data?.book) return <p>Not found</p>;
  return <h2>{data.book.title} ({data.book.year}), by {data.book.author.name}</h2>;
}
```

```tsx fragment
// After: src/BookDetails.tsx on TactiQL, rendered inside <QueryRoot> under the same Provider
import { startQuery } from './graphql';

export function BookDetails({ id }: { id: string }) {
  const query = startQuery();
  const book = query.book({ id });
  if (!book) return <p>Not found</p>;
  return <h2>{book.title} ({book.year}), by {book.author.name}</h2>;
}
```

- **Shared**: the client of the `Provider` above the screen, so its exchanges (an auth
  exchange, retries, persisted queries if the app has them) and its cache. With Graphcache,
  what the urql screens fetched answers the TactiQL query without a request when it has every
  field, and the other way round; spread the generated `graphcache` into the app's
  `cacheExchange({ ...graphcache, ...yours })` so both key the same types, and add
  `afterCacheExchange()` from `@tactiql/runtime` right after it, so tactiql sees what Graphcache
  forwards ([Coming from urql and Graphcache](#coming-from-urql-and-graphcache)); without it, a
  TactiQL screen whose query Graphcache asks again and then drops (an answer moved what it reads
  to objects the cache lacks) shows its loading state for good in production, and the line that
  fixes it is `exchanges: [cacheExchange({ ...graphcache, ...yours }), afterCacheExchange(), fetchExchange]`.
  With urql's document
  cache each query is its own document, as two `useQuery` documents are.
- **A mutation written with `useMutation`, and TactiQL queries**: the document cache asks again
  every query whose result has the type the mutation returns, the TactiQL ones too; Graphcache
  applies the result and the app's `updates`, and TactiQL queries read the cache as `useQuery`
  does. **A TactiQL mutation, and `useQuery` screens**: the same, the other way round; under the
  document cache TactiQL also refetches its own queries that can hold the type in a list
  ([Coming from urql and Graphcache](#coming-from-urql-and-graphcache)).
- **Going back**: delete the component (and `QueryRoot`, `tactiql.config.ts`, the generated
  files and the `tactiql()` line); nothing else of the app was changed.

## Coming from urql and Graphcache

tactiql runs on urql: the `Client`, its exchanges and `Provider` are yours. What changes is
how the cache learns about a mutation. An app on Graphcache keeps it: `graphcache: true` in the
config says so (`tactiql init` writes it when it finds your client), since TactiQL otherwise
compiles for urql's document cache.

- **Instead of `cache.invalidate` and `updates`**: what follows is urql's document cache
  (`cacheExchange` from `@urql/core`). Every query carries the object types its response
  can contain, so a mutation that returns a `Todo` refetches every query and loaded page
  that can contain one in a list, also a list that was empty; a mounted query that only
  holds that `Todo` by key, with every field it reads in the result, is patched instead
  ([the cache](mutations.md#the-cache)). `tactiql print` lists each operation's
  `# typenames`. A mutation that returns a scalar (`deleteTodo: Boolean`) names what it
  changed: `{ remove: todo }`, or `{ refetch: ['Todo'] }` ([Lists](mutations.md#lists-remove-and-insert)); `refetch: false` sends
  nothing more. For anything else, `refetch(query)` where the query starts, and
  `optimistic` and `insert` for what should show before the server answers.
- **Graphcache keeps working**: every selection has its key fields, so a mutation result
  updates the objects it returns, and its `updates`, `optimistic` and `resolvers` configs
  apply as before. It does not refetch by type: a list it does not update (an added or
  removed item) needs `insert`/`remove`, `updates` or `refetch()`. A count or a list on a parent object
  (`viewer.openCount`) refreshes only when the mutation's result selects it or a
  [`patch`](mutations.md#objects-the-result-does-not-return-patch) writes it (the patch's queries are asked
  again with either cache).
- **`relayPagination()` and `startPages()` do not combine**: Graphcache answers each
  page's query with every page merged, so the pages `startPages()` chains by their cursors
  no longer hold what it asked for. Use `startPages()` on a field without
  `relayPagination()`, and drop that field's resolver when moving a feed over.
- **A request already on its way**: urql sends no query of a query and variables it has on
  its way; whoever asks again gets that request's answer. tactiql keeps that, except where the
  answer would predate a mutation: a mutation's refetch is sent also while a request from
  before it is on its way (urql 6.0.4 would drop it: tactiql asks urql for the key once with
  `cache-first`, which lets go of it, and then sends the `network-only` ask), and
  `refetch(query)` and `api.fetch()` take a request on its way only when it was sent after this
  client's last mutation. Requests on their way are told apart one by one: an older answer
  that comes first leaves the newer request shareable, and with `afterCacheExchange()` an
  older answer that comes after a newer one is dropped (`superseded`).
- **A screen that mounts as a mutation's result comes in**: urql's hooks subscribe in an
  effect after the screen's render commits, and a result that lands in between finds no
  reader of the screen's query: urql's document cache lets go of that query's result and
  asks nothing. tactiql counts the screen as mounted from its commit, so the outcome does not
  depend on when the result lands: a query the refetch rule (or `refetch: false`, [Lists](mutations.md#lists-remove-and-insert)) leaves
  alone keeps what the screen shows, and one the rule asks again is sent once, for the
  mutation (the request log's reason `mutation`), not as a new `mount`. Keeping it takes
  `afterCacheExchange()`, which answers the hook's read with what the screen shows and lets
  the cache store it again; without it that query is sent again (`mount`). With Graphcache,
  a second reader of a query that mounts while the query's ask for the mutation is on its
  way waits on that answer, as one that subscribed first does, instead of sending its own.
- **Refetching by type costs one request per loaded page**: a feed with 20 pages loaded
  sends 20 requests after each mutation that returns its type. Keep
  feeds that grow long on fields a frequent mutation does not return, or use Graphcache
  for them, which updates objects in place without requests.
- **Key fields** are one list for every type: `keyFields: ['id']` by default. A type keyed
  by another field adds it to the list (`['id', 'slug']`: each type selects the names it
  has), and `keyFields: false` selects only what the code reads (Graphcache then warns
  about objects without a key). A type of its own goes in `keys`: `{ Repository:
  ['nameWithOwner'] }`, or `{ ReactionGroup: null }` for one without a key. The generated
  `graphql.cache.ts` gives Graphcache the same `keys` ([the cache](mutations.md#the-cache)): drop the
  hand-written `keys` entries.
- **Interfaces and unions**: the generated `graphql.cache.ts` gives Graphcache their
  `possibleTypes`, so it matches fragments on them without guessing ("Heuristic Fragment
  Matching"). With `graphcache: 'schema'` it has the whole schema, and also answers a query
  it has only in part (a nullable field it lacks is `null`); tactiql shows that only to a
  query with `partial: true` (see [The cache](mutations.md#the-cache)).
- **A query sent while a mutation runs**: Graphcache (9.0.3) answers it with `null` data
  and no error when the response comes after the mutation's, the mutation returns an
  object and the cache has the same field with other arguments; it keeps nothing of the
  response and does not ask again. tactiql shows such an answer as loading, not as a
  failure, and asks the network once more when no mutation runs (reason `stale`, cause
  `empty`); an answer to that request without data fails. A mutation the app sends with
  `client.mutation` counts as running too, until its result or until the app lets go of it.
- **A query another query's answer left without its data**: when an answer moves what a
  query reads to an object whose fields the cache lacks, Graphcache (9.0.3) asks the query
  again by itself, and in the pass of a query's answer it drops that ask when the read
  misses: nothing is sent, and urql has already handed the last result out again as stale,
  so its readers would wait for good. tactiql sees what the cache forwards through an exchange
  of its own right after the cache, `afterCacheExchange()` (`connect(options)` puts it there
  by itself; a client you make takes one line, below). When the cache asks a query again,
  someone reads it, and by the end of that dispatch the ask has no result, the exchange did
  not see the cache forward it and nothing of its key is on its way, tactiql asks the query
  once, `network-only` (reason `stale`, cause `dropped`; the log marks the cache's ask
  `cancelled`, "the cache sent nothing: asked as #n"). Every such drop is asked, also a
  second one minutes later and one after an ask that failed, with two exceptions: not while a
  mutation is on its way (the cache sends what its optimistic data held back once it
  settles), and not for two queries whose answers undo each other's data (the drop comes in
  the dispatch caused by the answer tactiql asked for, of a query whose own last answer came
  from such an ask too): development names the loop, the log marks the ask `cancelled`
  ("not asked, two queries undo each other's data"), and the readers keep what they show.
  `context.fetchOptions` stays yours: tactiql neither reads nor replaces it. The same exchange,
  with either cache, drops a network answer whose request was sent before the request of an
  answer it passed already for the same query and variables, before the cache stores it: a
  slow refresh from before a mutation that answers after the mutation's refetch did never
  replaces it, on screen or in the cache (the request log's outcome `superseded`).

  ```ts fragment
  import { afterCacheExchange } from '@tactiql/runtime';

  exchanges: [cacheExchange({ ...graphcache, updates }), afterCacheExchange(), fetchExchange],
  ```

  Right after the cache: an exchange between them that holds operations (an async
  `mapExchange`, an auth exchange refreshing a token) goes after it. `connect(options)` finds
  the cache wherever it is in your list, by what it does (urql's `cacheExchange`, or the
  exchange that forwards a query marked as a miss of its cache, as Graphcache does), not by
  where it is. Listed above the cache, the exchange sees its own query come back from the
  cache: development says the line once, and tactiql leaves the exchange out on that client
  (above the cache it would drop what the cache has stored already). Without it tactiql cannot
  see what the cache forwards and asks nothing (the readers wait, as on urql alone), nor tell
  which request an answer is for: the user can see data from before a mutation. In
  development it says which line to add, once, when a reader still waits on such an ask a
  few seconds later or when such an answer comes. `tactiql init` writes the line into a client it makes, and names the file
  of a Graphcache client of yours that lacks it.

A Graphcache client, with the options `tactiql codegen` writes and the exchange after the cache:

```ts
// src/client.ts
import { afterCacheExchange } from '@tactiql/runtime';
import { cacheExchange } from '@urql/exchange-graphcache';
import { Client, fetchExchange } from 'urql';
import { graphcache } from './graphql.cache';

const updates = {}; // your Graphcache updates, as before
export const client = new Client({
  url: '/graphql',
  exchanges: [cacheExchange({ ...graphcache, updates }), afterCacheExchange(), fetchExchange],
});
```

## Coming from Apollo Client

TactiQL runs on urql, not on Apollo Client. A screen you move over runs on a urql client of its
own, next to the app's `ApolloClient`, and the rest of the app stays on Apollo. Move one screen
at a time. Install and run `tactiql init` as in [Adopting TactiQL in an app that uses
urql](#adopting-tactiql-in-an-app-that-uses-urql): the installer adds the urql packages, and
init writes the config, the generated module and `src/QueryRoot.tsx`. It finds no urql
client, so add one with `connect()` and render its `Provider` inside Apollo's:

```ts
// src/tactiql.ts
import { connect } from './graphql';

/** The client of the TactiQL screens: its own cache, beside Apollo's. */
export const api = connect({
  url: '/graphql',
  // What the app's Apollo `setContext` link adds, read again for each request.
  fetchOptions: () => ({ headers: { authorization: `Bearer ${localStorage.getItem('token') ?? ''}` } }),
});
```

```tsx
// src/TactiqlScreens.tsx
import { Provider } from '@tactiql/runtime/react';
import type { ReactNode } from 'react';
import { api } from './tactiql';

/** The client of the TactiQL screens below it. */
export function TactiqlScreens({ children }: { children: ReactNode }) {
  return <Provider value={api.client}>{children}</Provider>;
}
```

```tsx fragment
// src/main.tsx
import { ApolloProvider } from '@apollo/client';
import { TactiqlScreens } from './TactiqlScreens';

root.render(
  <ApolloProvider client={apolloClient}>
    <TactiqlScreens>
      <App />
    </TactiqlScreens>
  </ApolloProvider>,
);
```

One screen before and after:

```tsx fragment
// Before: src/TodoDetails.tsx on Apollo Client
const TodoQuery = gql`
  query Todo($id: ID!) {
    todo(id: $id) { id text status author { id name } }
  }
`;

export function TodoDetails({ id }: { id: string }) {
  const { data, loading, error } = useQuery(TodoQuery, { variables: { id } });
  if (loading) return <p>Loading todo…</p>;
  if (error) return <p role="alert">{error.message}</p>;
  if (!data?.todo) return <p>Not found</p>;
  return <h2>{data.todo.text} ({data.todo.status}), by {data.todo.author.name}</h2>;
}
```

```tsx
// src/TodoDetails.tsx
// After: on TactiQL, rendered inside <QueryRoot>
import { startQuery } from './graphql';

export function TodoDetails({ id }: { id: string }) {
  const query = startQuery();
  const todo = query.todo({ id });
  if (!todo) return <p>Not found</p>;
  return <h2>{todo.text} ({todo.status}), by {todo.author.name}</h2>;
}
```

Loading and errors move to `<QueryRoot>`, a `QueryBoundary` (Suspense and an error boundary in
one), as with Apollo's `useSuspenseQuery`.

- **Two caches**: neither client sees the other's requests or mutations. A TactiQL screen's
  first load sends a request even when Apollo already has the data, and the other way round.
  Move the screens that show the same objects together, a route at a time.
- **An Apollo mutation, TactiQL screens**: hand its result to the TactiQL client with
  `api.accept(result)`. Every TactiQL query that shows an object of the result (found by
  `__typename`, which Apollo adds, and `id`) shows its new fields; `{ refetch: ['Todo'] }`
  also asks again the TactiQL queries that can hold a `Todo` in a list, for an object added or
  removed ([Server components](server.md#server-components)). Without that, TactiQL screens show what they had until they fetch again.
- **A TactiQL mutation, Apollo screens**: Apollo learns nothing of it. Ask Apollo's queries
  that show what it changed again, `apolloClient.refetchQueries({ include: ['TodoList'] })`,
  or write its result into Apollo's cache with `cache.writeFragment` (it has `__typename` and
  the key fields).

  ```tsx fragment
  // An Apollo mutation: the TactiQL screens show its result.
  const [toggle] = useMutation(ToggleTodo, { onCompleted: (data) => api.accept(data.toggleTodo) });

  // A TactiQL mutation: the Apollo screens ask again.
  await mutation.toggleTodo({ id });
  await apolloClient.refetchQueries({ include: ['TodoList'] });
  ```

- **Links**: the TactiQL client does not go through Apollo's link chain. Its counterparts are
  urql's client options and exchanges: `setContext` is `fetchOptions` (a function is called
  for each request), `RetryLink` is `@urql/exchange-retry`, a token refresh is
  `@urql/exchange-auth`, and `onError` is a `mapExchange({ onError })`. Pass exchanges as
  `connect({ exchanges: [cacheExchange, retryExchange(options), fetchExchange] })`;
  `connect()` adds tactiql's own after the cache. `BatchHttpLink` has none: a screen's reads are
  one query already. Subscriptions need urql's `subscriptionExchange`.
- **The cache**: `connect()` gives the client urql's document cache, not a normalized one
  like Apollo's `InMemoryCache`. A mutation that returns a `Todo` patches the mounted
  queries that hold that `Todo` by key, and asks again the queries that can hold one in a list
  ([the cache](mutations.md#the-cache)). For a normalized cache, use Graphcache ([Coming
  from urql and Graphcache](#coming-from-urql-and-graphcache)): `typePolicies` with
  `keyFields` become the config's `keyFields` and `keys`, and the generated `graphql.cache.ts`
  gives Graphcache the `possibleTypes`.
- **Going back**: delete the component; once no screen uses TactiQL, delete `src/tactiql.ts`, the
  `Provider` and the files `tactiql init` wrote. Once no screen uses Apollo, delete
  `ApolloProvider` and its client.

| Apollo Client | tactiql |
| --- | --- |
| `useQuery`, `useSuspenseQuery` | `startQuery()`, then read fields off it; loading and errors go to a `QueryBoundary` |
| Fragments colocated with `gql`, `useFragment` | A parameter or prop typed `Todo`: what the function reads is its fragment |
| `skip` | A condition around the reads ([Not running a query](queries.md#not-running-a-query)) |
| `fetchPolicy` | `requestPolicy`: `'cache-first'`, `'cache-and-network'` or `'network-only'` ([Request policies](queries.md#request-policies)); `no-cache`, `cache-only` and `standby` have no counterpart |
| `pollInterval` | `pollInterval` ([Polling](queries.md#polling)) |
| `refetch()` of `useQuery` | `refetch(query)` ([Refetching](queries.md#refetching)) |
| `networkStatus === NetworkStatus.refetch` | `isRefreshing(query)`, also after a mutation asks the query again; a poll is not counted ([Keeping data on screen](queries.md#keeping-data-on-screen)) |
| `refetchQueries` on a mutation | Mostly nothing: the queries that can hold the mutation's type in a list ask again by themselves; `{ refetch: ['Todo'] }` names other types ([the cache](mutations.md#the-cache), [Lists](mutations.md#lists-remove-and-insert)) |
| `previousData` | `keepPrevious: true` and `isStale(query)` ([Keeping data on screen](queries.md#keeping-data-on-screen)) |
| `fetchMore` with `relayStylePagination()` or `offsetLimitPagination()` | `startPages()` ([Pagination](pagination.md#pagination)) |
| `useLazyQuery`, `client.query()` | `await api.fetch(definition, arg)` or `await api.query((query) => ...)` ([Queries outside components](definitions.md#queries-outside-components)) |
| `useMutation` | `startMutation()`, with `useAction()` for pending and error state |
| `optimisticResponse` | `{ optimistic: { ... } }` on the call ([Optimistic updates](mutations.md#optimistic-updates)) |
| `update(cache, result)`, `cache.modify`, `cache.evict` | `insert` / `remove` on the call for lists, `patch` for objects the result does not return ([Lists](mutations.md#lists-remove-and-insert)) |
| `errorPolicy: 'all'` | `partial: true` and `errorsOf()` ([Partial data](queries.md#partial-data)) |
| `useSubscription`, `subscribeToMore` | `subscription.todoAdded(args, reducer)`, or `{ insert }` into a list ([Mutations and subscriptions](mutations.md#mutations-and-subscriptions)) |
| `@client` fields, reactive variables (`makeVar`) | Derived values are functions of the data; the app's own state lives in React state, a context or a signal ([Client state](mutations.md#client-state)) |
| `@defer` | `<Later>` around the components that may come later ([A slow part of a page](later.md#a-slow-part-of-a-page)) |
| `createPersistedQueryLink` | `persisted: true` ([Persisted operations](setup.md#persisted-operations)) |
| `MockedProvider` | `mockClient(fixture)` from the generated `graphql.testing.ts` ([Testing](testing.md#testing)) |
| `getDataFromTree`, Apollo's Next.js integration | Server components and `<Hydrate>` ([Server components](server.md#server-components)) |

## Coming from Relay

The concepts carry over; most of the API is the code you already write. Relay's
compiler reads GraphQL in your components; tactiql's reads your components and writes the
GraphQL.

| Relay | tactiql |
| --- | --- |
| `useFragment(graphql\`fragment … on Issue\`, ref)` | A parameter or prop typed `Issue`: what the function reads is its fragment |
| `useLazyLoadQuery` | `startQuery()`, then read fields off it |
| `loadQuery` + `usePreloadedQuery` | `defineQuery()` + `api.preload(definition, arg)` in the route or on hover, `startQuery(definition, arg)` in the component |
| Fragment arguments (`@argumentDefinitions`, `@arguments`) | Props: `<Avatar user={user} size={128} />` specializes the fragment |
| `@refetchable` + `useRefetchableFragment` | `refetch(query)`; new variables are state in the component that starts the query, `keepPrevious: true` and `isStale()` keep the old data on screen |
| `usePaginationFragment` (`@connection`) | `startPages(issue, (issue, after = null) => issue.comments({ first, after }), next)`: page one in the parent's query, later pages through `node(id:)`, the config's `refetch` or `refetchFrom` ([Pagination](pagination.md#a-list-that-belongs-to-something)) |
| A paginated root query | `startPages((query, after = null) => query.issues({ first, after }), next)` |
| `@include` / `@skip` | `if` and `?:` around reads become `@include` |
| `@alias`, response key clashes | Automatic: the same field with other arguments gets its own response key; narrowing (`node.__typename === 'Issue'`) is a type condition |
| Type refinement on interfaces and unions | `if (actor.__typename === 'Bot')` selects `... on Bot` |
| `commitMutation` / `useMutation` | `startMutation()`, with `useAction()` for pending and error state |
| `optimisticResponse` | `{ optimistic: { ... } }`, also on payload wrappers ([Optimistic updates](mutations.md#optimistic-updates)) |
| `@appendEdge`, `@deleteEdge`, `ConnectionHandler` | `insert: { into: feed, value }` and `remove: issue` on the mutation call |
| `useSubscription` + `requestSubscription` | `subscription.issueCommentAdded({ issueId }, reducer)` |
| Suspense, error boundaries | `QueryBoundary` from the generated module, `partial: true`, `errorsOf()` ([Errors](queries.md#errors)) |
| `@required(action: THROW)` | A null check where you read it: `if (!issue.author) throw ...`; nothing bubbles a null to the parent fragment, and there is no `LOG` |
| Store updaters (`updater`, `commitLocalUpdate`) | Per call, by what changes: the result updates the objects it returns; `patch` writes objects it does not return and the root's own values ([`patch`](mutations.md#objects-the-result-does-not-return-patch)); `insert` / `remove` change lists; `api.accept(result)` takes a result that came from elsewhere (a server action); data without a key is refetched. With Graphcache, its `updates` config keeps working beside these |
| Client-only fields, client schema extensions, Relay Resolvers | Derived values are functions of the data (`label(issue: Pick<Issue, 'number' \| 'closed'>)`), and the app's own state (a selection, drafts, objects not saved yet) lives in React state, a context or a signal, keyed by the data's ids ([Client state](mutations.md#client-state)) |
| `@defer` / `@stream` | `@defer`: `<Later>` around the components that may come later ([A slow part of a page](later.md#a-slow-part-of-a-page)); `@stream`: none, a list that arrives in pieces is a feed ([A part that may come later](later.md#a-part-that-may-come-later)) |
| Persisted queries | `persisted: true` ([Persisted operations](setup.md#persisted-operations)) |
| An operation directive the schema declares (Shopify's `@inContext(country:)`) | `operationDirectives: { inContext: ['country'] }` in the config, the values on `connect({ directives })`, a call's own as its `directives` option ([Operation directives](definitions.md#operation-directives)) |
| `relay-test-utils` `MockPayloadGenerator` | `mock()` from `@tactiql/runtime/testing` ([Testing](testing.md#testing)) |

---

Next: [The CLI and coding agents](cli.md) · [All guides](README.md)
