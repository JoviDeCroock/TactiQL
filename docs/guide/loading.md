# Loading, refreshing and errors

Show a loading state, let people retry a failed load, refresh the data, and keep the old list on
screen while a new one loads.

On this page:

- [Loading and errors](#loading-and-errors): `QueryBoundary`, what to show a user, partial data
- [Refetching](#refetching) after a click
- [Query options](#query-options): [polling](#polling), [`keepPrevious`](#keeping-data-on-screen)
  and [cache policies](#request-policies)

## Loading and errors

`QueryBoundary` from the generated module shows a loading state, and an error when a first load fails.
It is React's `Suspense` and an error boundary in one. The `QueryRoot` that `tactiql init` wrote is a
`QueryBoundary` for the whole app. Add more to give one part of a page its own loading and error
state:

```tsx
// src/InboxScreen.tsx
import { QueryBoundary, startQuery } from './graphql';

function Inbox() {
  const todos = startQuery().todos({ limit: 5 });
  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}

export function InboxScreen() {
  return (
    <QueryBoundary pending={<p>Loading…</p>} fallback={(_error, retry) => <p>The inbox could not load. <button onClick={retry}>Try again</button></p>}>
      <Inbox />
    </QueryBoundary>
  );
}
```

`pending` shows while a query below loads for the first time. `fallback` is an element or a function
of the error and `retry`. Calling `retry` renders the children again and asks the server once more
for the queries that failed. Nothing is sent while the error shows. Nest a boundary around a part of
the page to keep its failures there.

Like any React error boundary, one that has failed stays failed when its parent renders again. A filter
or search changed above it would leave the error on screen until the user presses Try again. Give
the boundary a `key` of what the user can change, and keep the controls outside it:

```tsx
// src/StatusScreen.tsx
import { useState } from 'react';
import { QueryBoundary, startQuery, type Status } from './graphql';

function Results({ status }: { status: Status }) {
  const todos = startQuery().todos({ status, limit: 5 });
  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}

export function StatusScreen() {
  const [status, setStatus] = useState<Status>('OPEN');
  return (
    <>
      <button onClick={() => setStatus('OPEN')}>Open</button>
      <button onClick={() => setStatus('DONE')}>Done</button>
      <QueryBoundary key={status} pending={<p>Loading…</p>} fallback={(_error, retry) => <button onClick={retry}>Try again</button>}>
        <Results status={status} />
      </QueryBoundary>
    </>
  );
}
```

A new `key` also starts the part below from scratch: its state is gone, and `pending` shows while the
new data loads. Leave the `key` out where a query uses [`keepPrevious`](#keeping-data-on-screen).

Changed arguments and a feed's first page count as a first load too. A first load throws on a
network error and on any GraphQL error, even when some data came along. To show that data, see [Partial
data](#partial-data).

**Later failures never throw.** When a refetch or an extra page fails, the data stays on screen.
`refetch` rejects, and a feed sets `feed.error`, which `feed.retry()` tries again.

### What to show a user

`error.message` is written for developers: it names the operation and the failing path. Show your
own text, and take details from the error's fields:

| Error | From | Fields |
| --- | --- | --- |
| `QueryError` | A first load, a `<Later>` part, `refetch` | `errors` (each with `message`, `path`, `extensions`), `operation`, and `networkError` when the request itself failed |
| `FeedError` | `feed.error` | As `QueryError`, plus `during`: what the feed was doing |
| urql's `CombinedError` | A mutation | `graphQLErrors`, `networkError` |

`QueryBoundary` catches every error below it, including a bug in a component.
`error instanceof QueryError` tells them apart. Import `QueryError` from `@tactiql/runtime/react` or
`/preact`.

### Partial data

A server can answer with data and errors together. With `partial: true` the query shows what
arrived. The failed fields are `null` where the schema allows it, and `errorsOf(query)` lists the
errors:

```tsx
// src/Authors.tsx
import { errorsOf, startQuery } from './graphql';

export function Authors() {
  const query = startQuery({ partial: true });
  const todos = query.todos({ limit: 5 });
  const errors = errorsOf(query);
  return (
    <section>
      {errors.length > 0 && <p>Could not load {errors.map((error) => error.path?.join('.')).join(', ')}</p>}
      <ul>{todos.map((todo) => <li key={todo.id}>{todo.author.name}</li>)}</ul>
    </section>
  );
}
```

`error.path` uses the schema's field names, such as `['todos', 0, 'text']`. For a feed, write
`startPages(page, next, { partial: true })`. Without `partial: true`, calling `errorsOf` is an error
(TACTIQL1100), because such a query never shows data that came with errors.

## Refetching

Call `refetch(query)` from an event handler or an effect:

```tsx
// src/Inbox.tsx
import { refetch, startQuery } from './graphql';

export function Inbox({ onRefreshed }: { onRefreshed: () => void }) {
  const query = startQuery();
  const todos = query.todos({ limit: 5 });
  const refresh = () => refetch(query).then(onRefreshed, () => alert('The inbox could not refresh. Try again in a moment.'));
  return (
    <section>
      <button onClick={refresh}>Refresh</button>
      <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>
    </section>
  );
}
```

The data stays on screen while the request runs. The promise resolves once fresh data is in, and
rejects when the request fails, in which case the last good data stays.

- `refetch()` takes what `startQuery()` or `startPages()` returned. A hook of yours may pass it on. A
  child cannot refetch from a todo it was given (TACTIQL1066): pass it an `onRefresh` prop.
- The fresh data arrives with the next render. After `await refetch(query)`, the variable `query`
  still holds the data of the render that made the call.
- Every mounted component that started this query gets the fresh data.
- It asks the network by default. Pass `{ requestPolicy: 'cache-and-network' }` to change that.
- Objects the answer leaves unchanged stay the same objects, so a `memo` row whose todo did not change
  does not render again ([when they are new](#objects-that-stay-the-same)).

**You rarely need it after a mutation.** Mounted queries that show what the mutation returned are
updated from its result or asked again automatically. See [What a mutation asks
again](cache.md#what-a-mutation-asks-again).

**Requests are shared.** A refetch joins a request for the same data that is already on its way. The
exception is a request sent before your last mutation: then the refetch sends its own, so
`await mutation(...)` followed by `await refetch(query)` shows data from after the mutation.

## Query options

Pass options to `startQuery(options)`. [`startPages()`](pagination.md), which loads a list page by
page, takes them as its third argument.

| Option | `startQuery` | `startPages` | What it does |
| --- | --- | --- | --- |
| `keepPrevious` | yes | yes | Keeps the data on screen while new arguments load. See [Keeping data on screen](#keeping-data-on-screen) |
| `pollInterval` | yes | yes | Refetches every so many milliseconds. See [Polling](#polling) |
| `partial` | yes | yes | Shows data that came with errors. See [Partial data](#partial-data) |
| `requestPolicy` | yes | | `'cache-first'` (default), `'cache-and-network'` or `'network-only'`. See [Request policies](#request-policies) |
| `directives` | yes | yes | Values for this call's [operation directives](definitions.md#operation-directives) |
| `stableUnder` | yes | yes | Fields that can't move an item in or out of the list, so a mutation of them doesn't ask again. See [The cache](cache.md#a-querys-list-that-a-mutation-leaves-alone) |

To run a query declared outside a component
([a definition](definitions.md#queries-outside-components)), write
`startQuery(definition, arg, options)`.

There is no option to pause a query. [Put a condition around its reads](queries.md#skip-a-query).

### Polling

`startQuery({ pollInterval: 30_000 })` refetches every 30 seconds while the component is mounted and
the page is visible. A page that becomes visible after more than an interval refetches at once. A
poll that fails keeps the data on screen.

Polling also goes on after a first load that failed. The `QueryBoundary` above keeps its `fallback` on
screen, asks again on each tick, and shows the component once an answer is in. An error boundary of
your own doesn't: it unmounted the component, so nothing asks until you reset it.

`startPages(page, next, { pollInterval })` asks for every loaded page again on each tick, and shows
them once all are in. It skips a tick while another request of the feed is running. A poll that
fails keeps the list and sets `feed.error`. The next tick tries again, or call `feed.retry()`.

### Keeping data on screen

With `keepPrevious: true`, the old results stay visible while a new search loads, without a Suspense
fallback. `isStale(query)` is `true` meanwhile.

```tsx
// src/SearchResults.tsx
import { isStale, startQuery } from './graphql';

export function SearchResults({ text }: { text: string }) {
  const query = startQuery({ keepPrevious: true });
  const results = query.search({ text });
  return (
    <ul style={{ opacity: isStale(query) ? 0.5 : 1 }}>
      {results.map((result) => <li key={result.id}>{result.__typename === 'Todo' ? result.text : result.name}</li>)}
    </ul>
  );
}
```

This applies when an argument changes. When a condition around a read changes, the old data may lack
fields that the new render reads, so the component suspends.

`isRefreshing(query)` tells you that the data on screen is being asked for again:

```tsx
// src/RecentTodos.tsx
import { isRefreshing, isStale, refetch, startQuery } from './graphql';

export function RecentTodos({ limit }: { limit: number }) {
  const query = startQuery({ keepPrevious: true });
  const todos = query.todos({ limit });
  return (
    <section aria-busy={isRefreshing(query)}>
      <button onClick={() => refetch(query).catch(() => alert('Could not refresh.'))}>Refresh</button>
      {isRefreshing(query) && <small>Updating…</small>}
      <ul style={{ opacity: isStale(query) ? 0.5 : 1 }}>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>
    </section>
  );
}
```

| | `isStale(query)` | `isRefreshing(query)` |
| --- | --- | --- |
| First load (the component suspends) | `false` | `false` |
| `limit` changed, old list still shown | `true` | `false` |
| Refresh clicked, or a mutation asked the query again | `false` | `true` |
| A poll is running | `false` | `false` |
| `loadMore()` on a feed | `false` | `false` (use `feed.loading`) |

Both take what `startQuery()` or `startPages()` returned. Data read from a query, such as a single
todo, is an error (TACTIQL1066). On the server and during hydration `isRefreshing` is `false`.

React's `useDeferredValue` and `startTransition` also keep the old screen while an argument changes
([patterns 6 and 7](patterns.md#patterns)). `keepPrevious` works in Preact too.

### Request policies

`requestPolicy` is urql's setting:

| Policy | When a component that runs the query opens |
| --- | --- |
| `'cache-first'` (default) | Uses the cache when it has the data, otherwise asks the server |
| `'cache-and-network'` | Shows cached data and asks the server for fresh data |
| `'network-only'` | Asks the server |

Opening a component sends at most one request, whatever the policy.

**On a server-rendered page**, the first render in the browser uses the server's data and sends nothing,
even with `cache-and-network` or `network-only`. The policy applies from the next request on: new
arguments, a `refetch`, or the component opening again.

If your client has no cache exchange, components that are mounted together and read the same query
share one request. After the last one unmounts, the next mount asks again.

## Details

### Objects that stay the same

A new answer to a query on screen (a refetch, a poll, a query asked again after a mutation) keeps the
objects it did not change, so `memo` rows and effects that depend on them do not run again. A row that
moved is found by its `id`. What `startQuery()` returns is always a new object: the component that
starts the query renders.

You get new objects, also where nothing changed, from:

- a query with a [`<Later>`](later.md#a-slow-part-of-a-page) part
- an answer with errors, and the one after it
- the object a nested list belongs to: `board` in `startPages(board, ...)`

### Other cases

**A search box in Preact.** To send a new search while an earlier one is still loading, put a
`QueryBoundary` above the component. Preact's own `<Suspense>` waits for the first request before it
renders the new props.

**When a failed first load is retried.** The failure is kept until `retry`, a user's click, key
press, form submit or navigation, or about a second after the failed render. Until then, components
that ask for the same data get the same error and send nothing.

**Late answers.** An answer to an older request never replaces a newer one on screen or in the
cache. A client made by `connect(options)` does this. For a client of your own, see [Coming from
urql and Graphcache](adopting.md#coming-from-urql-and-graphcache).

**Refreshing server-rendered data.** With `staleWhileRevalidate` on urql's `ssrExchange`, data
restored from the HTML is asked for once more after hydration, one request per query and variables.

**Empty responses.** A response with neither data nor errors (`{ "data": null }`) counts as a
failure everywhere.

**`refetch` and friends on a scalar result.** `refetch`, `errorsOf`, `isStale` and `isRefreshing`
work on a definition that returns a string, a number or an array when you call them on the `const`
declared with `startQuery(definition)`. After passing such a value through a prop or a hook, they
are refused (TACTIQL1161).

---

Next: [Sharing data between components](components.md) · [All guides](README.md)
