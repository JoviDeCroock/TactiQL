# Adopting TactiQL

Move an existing app over one screen at a time. The rest of the app keeps its client.

- [From urql](#adopting-tactiql-in-an-app-that-uses-urql), and [with Graphcache](#coming-from-urql-and-graphcache)
- [From Apollo Client](#coming-from-apollo-client)
- [From Relay](#coming-from-relay)
- [In a very large app](#starting-with-one-feature-in-a-large-app)

## Adopting TactiQL in an app that uses urql

TactiQL runs on urql, so the new screen uses the client you have, with its exchanges and cache.
Install the packages from your app's directory:

```sh
npm install @tactiql/runtime
npm install -D @tactiql/cli @tactiql/compiler @tactiql/vite-plugin
npx --no -- tactiql init --dry-run   # shows what it would do
npx --no -- tactiql init
```

Check your versions first: TactiQL needs [`urql` 5 and `@urql/core` 6.0.3 or later](setup.md#setup). For
Next.js or another bundler, see [Bundlers, Next.js and monorepos](bundlers.md).

`tactiql init` finds your schema, your tsconfig and your urql client. It adds `tactiql()` to the Vite
config and the generated files to ESLint's `globalIgnores`, or prints the lines to add. It writes only
files you do not have yet:

- `tactiql.config.ts`, the config
- `src/graphql.ts` and `src/graphql.testing.ts`, generated from the schema
- `src/QueryRoot.tsx`, which shows loading and errors
- `src/graphql.cache.ts`, if your client uses Graphcache
- a first component that reads a field of your schema, which nothing renders yet
- a section in `AGENTS.md` for [coding agents](cli.md#working-with-coding-agents), unless you add `--no-agents`

If you have no schema file, introspect your endpoint with `tactiql init --schema <url>`. Add
`--header "Authorization: Bearer $TOKEN"` if it needs one. The header is not saved.

You can stay on TypeScript 5. If your tsconfig uses `baseUrl`, which TypeScript 7 removed, `init` tells
you what to write instead.

### Move one screen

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

Render the new component inside `<QueryRoot>`, under the `Provider` you have.
[`examples/adopt-urql`](../../examples/adopt-urql/README.md) runs both versions on one client.

Once the screen works, run `npx --no -- tactiql codegen --snapshot` and commit
`tactiql.operations.graphql`. Pull requests then show [what a change costs](costs.md#what-a-change-costs).

### How the two sides work together

- **Mutations on either side update both.** After a `useMutation`, the document cache asks again every
  query that has the returned type, including TactiQL's. A TactiQL mutation does the same for your
  `useQuery` screens.
- **With Graphcache**, both sides read the same cache. Data one side fetched answers the other when
  every field is there. Replace `cacheExchange()` with `normalizedCache()`, as [below](#coming-from-urql-and-graphcache).
- **To go back**, delete the component, `QueryRoot`, `tactiql.config.ts`, the generated files and the
  `tactiql()` line.

If you create the client yourself with urql's document cache, put `afterCacheExchange()` from
`@tactiql/runtime` right after `cacheExchange`. It keeps a slow, older answer from replacing a newer
one. An exchange that delays operations, such as an auth exchange, goes after both.

## Coming from urql and Graphcache

Keep Graphcache if you use it. Set `graphcache: true` in the config (`tactiql init` does when it finds
your client) and make the client like this:

```ts
// src/client.ts
import { normalizedCache } from '@tactiql/runtime/graphcache';
import { Client, fetchExchange } from 'urql';
import { graphcache } from './graphql.cache';

const updates = {}; // your Graphcache updates, as before
export const client = new Client({
  url: '/graphql',
  exchanges: [normalizedCache({ ...graphcache, updates }), fetchExchange],
});
```

Use `normalizedCache()` and not Graphcache's `cacheExchange()`. On `cacheExchange()`, a TactiQL screen
can stay in its loading state in production when Graphcache drops a request.

What changes from your current setup:

| You have | With TactiQL |
| --- | --- |
| Hand-written `keys` | Delete them. They are generated from the config's `keyFields` and [`keys`](cache.md#keys) |
| `updates`, `optimistic`, `resolvers` | Keep working |
| `updates` that add or remove list items | Keep them, or use [`insert` and `remove`](lists.md#remove-and-insert) on the call |
| `updates` for a count on a parent | Keep them, or use [`patch`](mutations.md#objects-the-result-does-not-return-patch) on the call |
| `relayPagination()` | Remove it from any field you read with [`startPages()`](pagination.md#pagination). The two do not combine |
| `schema` for partial results | Set `graphcache: 'schema'`. Partial data shows in queries with [`partial: true`](loading.md#partial-data) |

[What Graphcache asks again](cache.md#what-graphcache-asks-again) lists when a query is refetched.

If you used `cache.invalidate` mainly to refetch, urql's document cache may be enough: TactiQL
[asks the right queries again](cache.md#what-a-mutation-asks-again) by the types a mutation returns.
It sends one request per loaded page, so a feed with 20 pages sends 20. For long feeds, declare
[`stableUnder`](cache.md#a-querys-list-that-a-mutation-leaves-alone) or stay on Graphcache.

## Coming from Apollo Client

TactiQL screens run on a urql client of their own, next to your `ApolloClient`.

```sh
npm install @tactiql/runtime @urql/core urql
npm install -D @tactiql/cli @tactiql/compiler @tactiql/vite-plugin
npx --no -- tactiql init
```

Create the second client:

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

Render it inside Apollo's provider:

```tsx fragment
// src/main.tsx
import { ApolloProvider } from '@apollo/client';
import { TactiqlScreens } from './TactiqlScreens';

root.render(
  <ApolloProvider client={apolloClient}>
    <TactiqlScreens>
      {/* The app as it is. Each screen you move gets a <QueryRoot> of its own, as below. */}
      <App />
    </TactiqlScreens>
  </ApolloProvider>,
);
```

### Move one screen from Apollo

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

Put `<QueryRoot>`, which `tactiql init` wrote, around the screen where you render it. It shows the
loading message, and an error with a Retry button:

```tsx fragment
<QueryRoot><TodoDetails id={id} /></QueryRoot>
```

Give each screen you move its own. One around the whole app would hide the Apollo screens while a
TactiQL screen loads.

### Shared components that keep their codegen types

A screen you move often renders components that other, unmoved screens use too: an avatar, a card. Leave
their props typed by the fragment your code generator wrote, and make those props in the moved screen. **A
function whose return type is the fragment type fetches exactly the fields of that type:**

```tsx
// src/codegen.ts
// What GraphQL Code Generator writes for the fragment of TodoCard
export type TodoCardFragment = {
  __typename?: 'Todo';
  id: string;
  text: string;
  author: { __typename?: 'User'; id: string; name: string; avatar: string };
};
```

```tsx
// src/TodoCard.tsx
// Shared with the Apollo screens, unchanged
import type { TodoCardFragment } from './codegen';

export function TodoCard({ todo }: { todo: TodoCardFragment }) {
  return <p><img src={todo.author.avatar} alt="" /> {todo.author.name}: {todo.text}</p>;
}
```

```tsx
// src/OpenTodos.tsx
import type { TodoCardFragment } from './codegen';
import { startQuery, type Todo, type User } from './graphql';
import { TodoCard } from './TodoCard';

// Each asks for every field of its return type.
const plainTodo = (todo: Todo): Omit<TodoCardFragment, 'author'> => todo;
const plainAuthor = (author: User): Omit<TodoCardFragment['author'], 'avatar'> => author;

// A field with arguments is a call in TactiQL, so it is written after the spread.
const card = (todo: Todo): TodoCardFragment => ({
  ...plainTodo(todo),
  author: { ...plainAuthor(todo.author), avatar: todo.author.avatar({ size: 32 }) },
});

export function OpenTodos() {
  const todos = startQuery().todos({ status: 'OPEN' });
  return <>{todos.map((todo) => <TodoCard key={todo.id} todo={card(todo)} />)}</>;
}
```

`npx --no -- tactiql print OpenTodosQuery` shows what is asked for. When the fragment gains a field, so
does the query. Once no unmoved screen renders the component, type its prop `Todo` and delete the
functions.

Two things differ between the types of the two tools:

- **Enums.** A code generator may write `enum Status { Open = 'OPEN' }`, where TactiQL writes the union
  `'OPEN' | 'DONE'`, and `tsc` refuses one for the other. `` `${Status}` `` is the union of an enum: use it in
  the return type, `Omit<TodoCardFragment, 'status'> & { status: `${Status}` }`, and in the shared prop.
- **Fragments on an interface or a union** are unions in codegen's types, and `Omit` of a union keeps only
  the fields every member has. The others would not be fetched, and `tsc` says so only where the shared
  component requires them. Leave a field out of each member instead:
  `type Without<T, Key extends PropertyKey> = T extends unknown ? Omit<T, Key> : never`.

### Keep both caches in step

The two clients do not see each other's requests or mutations. The first load of a TactiQL screen
sends a request even when Apollo already has the data, and the other way round. Move screens that
show the same objects together, for example a route at a time. Until then, pass mutation results across:

```tsx fragment
// An Apollo mutation: the TactiQL screens show its result.
const [toggle] = useMutation(ToggleTodo, { onCompleted: (data) => api.accept(data.toggleTodo) });

// A TactiQL mutation: the Apollo screens ask again.
await mutation.toggleTodo({ id });
await apolloClient.refetchQueries({ include: ['TodoList'] });
```

`api.accept(result)` updates the objects it finds by `__typename` and `id`. For an object that was
added or removed, also ask the lists again with `{ refetch: ['Todo'] }`, as in
[server actions](server.md#mutations-and-server-actions).

### Links become exchanges

The TactiQL client does not use Apollo's links. Pass urql's counterparts to `connect()`:

| Apollo link | urql |
| --- | --- |
| `setContext` | `fetchOptions`, a function called for each request |
| `RetryLink` | `@urql/exchange-retry` |
| Token refresh | `@urql/exchange-auth` |
| `onError` | `mapExchange({ onError })` |
| `BatchHttpLink` | Not needed: a screen's reads are one query |
| WebSocket link | `subscriptionExchange` |

Write exchanges as `connect({ exchanges: [cacheExchange, retryExchange(options), fetchExchange] })`.

`connect()` uses the [document cache](cache.md). If you rely on Apollo's normalized cache, use
[Graphcache](cache.md#opting-in-to-the-normalized-cache) instead. `typePolicies` with `keyFields` become
the config's `keyFields` and `keys`.

### Apollo to TactiQL

| Apollo Client | TactiQL |
| --- | --- |
| `useQuery`, `useSuspenseQuery` | `startQuery()`, then read fields. Loading and errors go to a `QueryBoundary` |
| Fragments, `useFragment` | A prop typed `Todo`. What the component reads is its fragment |
| `skip` | A condition around the reads ([Skip a query](queries.md#skip-a-query)) |
| `fetchPolicy` | `requestPolicy` ([Request policies](loading.md#request-policies)). `no-cache`, `cache-only` and `standby` have no counterpart |
| `pollInterval` | `pollInterval` ([Polling](loading.md#polling)) |
| `refetch()` | `refetch(query)` ([Refetching](loading.md#refetching)) |
| `networkStatus === NetworkStatus.refetch` | `isRefreshing(query)` ([Keeping data on screen](loading.md#keeping-data-on-screen)) |
| `previousData` | `keepPrevious: true` and `isStale(query)` ([Keeping data on screen](loading.md#keeping-data-on-screen)) |
| `refetchQueries` on a mutation | Mostly nothing. Name other types with [`{ refetch: ['Todo'] }`](cache.md#choose-what-is-asked-again) |
| `fetchMore` with a pagination policy | `startPages()` ([Pagination](pagination.md#pagination)) |
| `useLazyQuery`, `client.query()` | `await api.fetch(definition, arg)` ([Queries outside components](definitions.md#queries-outside-components)) |
| `useMutation` | `startMutation()`, with [`useAction()`](mutations.md#pending-state-useaction) for pending and error state |
| `optimisticResponse` | `optimistic` on the call ([Optimistic updates](mutations.md#optimistic-updates)) |
| `update(cache, result)`, `cache.modify`, `cache.evict` | [`insert` and `remove`](lists.md#remove-and-insert) for lists, [`patch`](mutations.md#objects-the-result-does-not-return-patch) for objects the result does not return |
| `errorPolicy: 'all'` | `partial: true` and `errorsOf()` ([Partial data](loading.md#partial-data)) |
| `useSubscription`, `subscribeToMore` | `startSubscription()`, with `insert` for lists ([Subscriptions](subscriptions.md)) |
| `@client` fields, `makeVar` | React state, a context or a signal ([Client state](client-state.md)) |
| `@defer` | `<Later>` ([Parts that come later](later.md)) |
| `createPersistedQueryLink` | `persisted: true` ([Persisted operations](persisted.md)) |
| `MockedProvider` | `mockClient(fixture)` ([Testing](testing.md#testing)) |
| `getDataFromTree`, the Next.js integration | Server components and `<Hydrate>` ([Server rendering](server.md)) |

When no screen uses Apollo any more, delete `ApolloProvider` and its client. To go back instead, delete
the component, `src/tactiql.ts`, the `Provider` and the files `tactiql init` wrote.

## Coming from Relay

You know the ideas already: each component declares its data, and a compiler combines the fragments
into one query. The difference is that you write no GraphQL. TactiQL reads your components and
writes it.

| Relay | TactiQL |
| --- | --- |
| `useFragment` | A prop typed `Issue`. What the component reads is its fragment |
| `useLazyLoadQuery` | `startQuery()`, then read fields |
| `loadQuery` and `usePreloadedQuery` | `defineQuery()`, `api.preload(definition, arg)` in the route or on hover, `startQuery(definition, arg)` in the component |
| `@argumentDefinitions`, `@arguments` | Props: `<Avatar user={user} size={128} />` ([Fragment arguments](components.md#fragment-arguments)) |
| `@refetchable`, `useRefetchableFragment` | `refetch(query)`. Keep new variables in state where the query starts, with `keepPrevious: true` |
| `usePaginationFragment`, `@connection` | `startPages()` on the object that holds the list ([Lists inside an object](nested-lists.md)) |
| A paginated root query | `startPages((query, after = null) => query.issues({ first, after }), next)` |
| `@include`, `@skip` | `if` and `?:` around the reads |
| `@alias` | Automatic: each set of arguments gets its own response key |
| Type refinement | `if (actor.__typename === 'Bot')` |
| `useMutation`, `commitMutation` | `startMutation()`, with [`useAction()`](mutations.md#pending-state-useaction) for pending and error state |
| `optimisticResponse` | `optimistic` on the call ([Optimistic updates](mutations.md#optimistic-updates)) |
| `@appendEdge`, `@deleteEdge`, `ConnectionHandler` | [`insert` and `remove`](lists.md#remove-and-insert) on the call |
| `updater`, `commitLocalUpdate` | [`patch`](mutations.md#objects-the-result-does-not-return-patch) for objects the result does not return, `api.accept(result)` for a result from elsewhere |
| `useSubscription` | `startSubscription()` ([Subscriptions](subscriptions.md)) |
| Suspense, error boundaries | `QueryBoundary` ([Errors](loading.md#loading-and-errors)) |
| `@required(action: THROW)` | A null check where you read it: `if (!issue.author) throw ...` |
| Client schema extensions, Relay Resolvers | Functions of the data, and React state, a context or a signal ([Client state](client-state.md)) |
| `@defer` | `<Later>` ([A slow part of a page](later.md#a-slow-part-of-a-page)) |
| `@stream` | Not supported. Use a feed ([Without `@defer`](later.md#without-defer-a-query-of-its-own)) |
| Persisted queries | `persisted: true` ([Persisted operations](persisted.md)) |
| An operation directive of the schema | `operationDirectives` in the config ([Operation directives](definitions.md#operation-directives)) |
| `MockPayloadGenerator` | `mock()` and `mockClient()` ([Testing](testing.md#testing)) |

**A helper for the nodes of any connection**, such as `extractNodes(connection)` typed with a `<Node>` of its
own, is refused (TACTIQL1007): its type names no field, so the compiler cannot tell which nodes come back.
Write the `map` where you read the nodes, or a helper for each connection type:

```tsx
// src/RecentTodos.tsx
import { startQuery, type TodoConnection } from './graphql';

const todosOf = (connection: TodoConnection) => connection.edges.map((edge) => edge.node);

export function RecentTodos() {
  const todos = todosOf(startQuery().todoPages({ first: 10 }));
  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}
```

## Starting with one feature in a large app

Moving one screen of a large app needs no special setup. TactiQL loads the whole TypeScript project
but analyses only the files that can hold its data.

If `tactiql check` is slow because your first screens import much of the app, give TactiQL a smaller
project. To start with a catalog, create `tsconfig.tactiql.json`:

```json
{
  "extends": "./tsconfig.json",
  "include": ["src/catalog/**/*", "src/graphql.ts", "src/graphql.testing.ts"]
}
```

Set `tsconfig: 'tsconfig.tactiql.json'` in `tactiql.config.ts`. Your app keeps its usual type check.

- Extend the tsconfig your app uses, such as `tsconfig.app.json`.
- Imports are followed, so shared components and helpers are included. Global declarations are not:
  add them.
- Include every file that passes TactiQL data around. If a parent hands a todo to the catalog, include
  the parent.
- Between the old client and the new, pass plain values such as an id.

If a file outside the project imports `startQuery`, the build fails with [TACTIQL1265](errors.md) and
names the file to add. Widen `include` as you move screens, then switch back to the app's tsconfig.

---

Next: [Configuration](configuration.md) · [All guides](README.md)
